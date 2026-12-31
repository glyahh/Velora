pub(crate) mod backup;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::PathBuf,
    sync::Mutex,
};
use tauri::{State, WebviewWindow};
use uuid::Uuid;

use crate::{
    asset_preview::{self, Package, PreviewTicket},
    catalog::{AuthorizedAsset, CatalogItem},
    config, Studio,
};

type Result<T> = std::result::Result<T, String>;
const STORAGE: &str = "无法读写本机素材库";
const CHANGED: &str = "素材已更新，请重新打开后再操作";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    #[serde(flatten)]
    pub item: CatalogItem,
    pub version_key: Option<String>,
    #[serde(default)]
    pub trashed: bool,
    #[serde(default)]
    pub cover: Option<String>,
    #[serde(default)]
    pub review: Option<serde_json::Value>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    #[serde(flatten)]
    pub entry: Entry,
    pub revision: String,
    pub shared: bool,
    pub dirty: bool,
    pub conflict: bool,
    #[serde(skip)]
    pub base: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub items: Vec<Listing>,
    pub repository: Option<String>,
    pub sync_mode: String,
    pub last_sync: Option<String>,
}
struct Store {
    db: Connection,
    grants: HashMap<String, AuthorizedAsset>,
    pack_writers: usize,
    new_packs: HashSet<String>,
}
pub struct Library {
    state: Mutex<Store>,
    pub(crate) root: PathBuf,
    pub(crate) sync: crate::sync::Engine,
    pub repository: Option<String>,
    pub sync_lock: tokio::sync::Mutex<()>,
}
// A sync may hold a staged package across awaits while a local save reuses it.
// Only the last writer can release new, unreferenced files. Never sweep old packs.
pub(crate) struct PackWrite<'a>(&'a Library);

impl Drop for PackWrite<'_> {
    fn drop(&mut self) {
        let Ok(mut store) = self.0.lock_store() else {
            return;
        };
        store.pack_writers -= 1;
        if store.pack_writers != 0 || store.new_packs.is_empty() {
            return;
        }
        let mut unused = std::mem::take(&mut store.new_packs);
        if !store.db.is_autocommit() || retain_unused(&store.db, &mut unused).is_err() {
            return;
        }
        for key in unused {
            if let Ok(path) = self.0.pack_path(&key) {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn retain_unused(db: &Connection, keys: &mut HashSet<String>) -> rusqlite::Result<()> {
    let mut query = db.prepare("SELECT json_extract(body, '$.versionKey') FROM records")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        if let Some(key) = row.get::<_, Option<String>>(0)? {
            keys.remove(&key);
        }
    }
    Ok(())
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn query_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<Record> {
    let json: String = row.get(0)?;
    let entry = serde_json::from_str(&json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Record {
        entry,
        revision: row.get(1)?,
        shared: row.get(2)?,
        dirty: row.get(3)?,
        base: row.get(4)?,
        conflict: row.get(5)?,
    })
}
const COLUMNS: &str = "SELECT body,revision,shared,dirty,base,conflict IS NOT NULL FROM records";
impl Library {
    pub fn open(dir: PathBuf) -> Result<Self> {
        let config = config::load();
        let repository = config.assets_repository().map(|s| s.to_ascii_lowercase());
        let root = dir.join("library").join("v1");
        fs::create_dir_all(root.join("packs")).map_err(|_| STORAGE)?;
        let mut db = Connection::open(root.join("library.sqlite3")).map_err(|_| STORAGE)?;
        db.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, body TEXT NOT NULL, revision TEXT NOT NULL,
                shared INTEGER NOT NULL,dirty INTEGER NOT NULL,base TEXT,conflict TEXT);
            CREATE TABLE IF NOT EXISTS sync_positions(scope TEXT NOT NULL, id TEXT NOT NULL, head TEXT, digest TEXT, action TEXT, attempt TEXT, PRIMARY KEY(scope,id));
            CREATE TABLE IF NOT EXISTS originals(id TEXT PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);").map_err(|_|STORAGE)?;
        if let Some(repo) = &repository {
            let tx = db.transaction().map_err(|_| STORAGE)?;
            let previous: Option<String> = tx
                .query_row(
                    "SELECT value FROM settings WHERE key='repository'",
                    [],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| STORAGE)?;
            if previous.as_ref().is_some_and(|old| old != repo) {
                tx.execute_batch(
                    "UPDATE records SET shared=0,dirty=0,base=NULL,conflict=NULL;
                    DELETE FROM settings WHERE key IN ('lastSync','migration');
                    INSERT OR REPLACE INTO settings VALUES ('sync','off');",
                )
                .map_err(|_| STORAGE)?;
            }
            tx.execute(
                "INSERT OR REPLACE INTO settings VALUES ('repository',?1)",
                [repo],
            )
            .map_err(|_| STORAGE)?;
            tx.commit().map_err(|_| STORAGE)?;
        }
        Ok(Self {
            sync: crate::sync::Engine::open(&db)?,
            state: Mutex::new(Store {
                db,
                grants: HashMap::new(),
                pack_writers: 0,
                new_packs: HashSet::new(),
            }),
            root,
            repository,
            sync_lock: tokio::sync::Mutex::new(()),
        })
    }

    fn lock_store(&self) -> Result<std::sync::MutexGuard<'_, Store>> {
        self.state.lock().map_err(|_| STORAGE.into())
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>> {
        self.lock_store()?
            .db
            .query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|_| STORAGE.into())
    }
    pub fn set(&self, key: &str, value: &str) -> Result<()> {
        self.lock_store()?
            .db
            .execute(
                "INSERT OR REPLACE INTO settings VALUES (?1,?2)",
                params![key, value],
            )
            .map_err(|_| STORAGE)?;
        Ok(())
    }
    pub fn records(&self) -> Result<Vec<Record>> {
        let store = self.lock_store()?;
        let mut query = store.db.prepare(COLUMNS).map_err(|_| STORAGE)?;
        let rows = query.query_map([], query_record).map_err(|_| STORAGE)?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| STORAGE.into())
    }
    pub fn snapshot(&self) -> Result<Snapshot> {
        // The grid requests image bytes separately, only for visible records.
        let items = self.with_db(|db| {
            let mut query = db.prepare(
                "SELECT json_remove(body, '$.cover'), revision, shared, dirty, base,
                    conflict IS NOT NULL, json_extract(body, '$.cover') IS NOT NULL FROM records",
            )?;
            let rows = query.query_map([], |row| {
                Ok(Listing {
                    record: query_record(row)?,
                    has_cover: row.get(6)?,
                })
            })?;
            rows.collect()
        })?;
        Ok(Snapshot {
            items,
            repository: self.repository.clone(),
            sync_mode: self.setting("sync")?.unwrap_or_else(|| "pull".into()),
            last_sync: self.setting("lastSync")?,
        })
    }
    pub fn lookup(&self, id: &str) -> Result<Option<Record>> {
        let store = self.lock_store()?;
        store
            .db
            .query_row(&format!("{COLUMNS} WHERE id=?1"), [id], query_record)
            .optional()
            .map_err(|_| STORAGE.into())
    }
    fn pack_path(&self, key: &str) -> Result<PathBuf> {
        if key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("无效素材版本".into());
        }
        Ok(self.root.join("packs").join(key))
    }
    pub fn pack(&self, key: &str) -> Result<Package> {
        asset_preview::read_package(&self.pack_path(key)?, key)
            .map_err(|_| "素材包缺失或损坏".into())
    }
    fn checked_bytes(files: &Package) -> Result<Vec<u8>> {
        if files.len() > 1024 || files.keys().any(|name| !asset_preview::valid_member(name)) {
            return Err("素材包包含无效文件名".into());
        }
        let bytes = serde_json::to_vec(files).map_err(|_| STORAGE)?;
        if bytes.len() > 192 * 1024 * 1024 {
            return Err("素材包过大".into());
        }
        asset_preview::validate_package(files).map_err(|_| "素材包未通过清单或文件校验")?;
        Ok(bytes)
    }
    pub(crate) fn pack_write(&self) -> Result<PackWrite<'_>> {
        self.lock_store()?.pack_writers += 1;
        Ok(PackWrite(self))
    }

    pub fn stage(&self, files: &Package) -> Result<String> {
        let bytes = Self::checked_bytes(files)?;
        let key = hash(&bytes);
        let mut store = self.lock_store()?;
        let tracking = store.pack_writers != 0;
        self.stage_bytes(&key, &bytes, tracking.then_some(&mut store.new_packs))?;
        Ok(key)
    }
    fn stage_bytes(
        &self,
        key: &str,
        bytes: &[u8],
        created: Option<&mut HashSet<String>>,
    ) -> Result<()> {
        let path = self.pack_path(key)?;
        let existed = path.try_exists().map_err(|_| STORAGE)?;
        if existed && self.pack(key).is_ok() {
            return Ok(());
        }
        let mut temp =
            tempfile::NamedTempFile::new_in(self.root.join("packs")).map_err(|_| STORAGE)?;
        temp.write_all(bytes).map_err(|_| STORAGE)?;
        temp.as_file().sync_all().map_err(|_| STORAGE)?;
        if existed {
            temp.persist(&path).map_err(|_| STORAGE)?;
        } else {
            temp.persist_noclobber(&path).map_err(|_| STORAGE)?;
            if let Some(created) = created {
                created.insert(key.to_owned());
            }
        }
        Ok(())
    }
    pub fn grant(&self, id: &str, key: &str) -> Option<AuthorizedAsset> {
        let path = self.pack_path(key).ok()?;
        let mut store = self.lock_store().ok()?;
        if let Some(old) = store.grants.get(id).filter(|g| g.version.commit_sha == key) {
            return Some(old.clone());
        }
        let rec = store
            .db
            .query_row(&format!("{COLUMNS} WHERE id=?1"), [id], query_record)
            .ok()?;
        if rec.entry.trashed || rec.entry.version_key.as_deref() != Some(key) {
            return None;
        }
        let grant = AuthorizedAsset::installed(id, key, path);
        store.grants.insert(id.to_owned(), grant.clone());
        Some(grant)
    }
    pub(crate) fn with_db<T>(
        &self,
        f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> Result<T> {
        let guard = self.lock_store()?;
        f(&guard.db).map_err(|_| STORAGE.into())
    }
    fn validate_entry(entry: &Entry) -> Result<()> {
        let id = &entry.item.id;
        if Uuid::parse_str(id).is_err()
            || entry.item.name.trim().is_empty()
            || entry.item.name.chars().count() > 255
        {
            return Err("请检查组件名称和编号".into());
        }
        if let Some(cover) = entry.cover.as_ref() {
            if cover.len() > 3 * 1024 * 1024 || !valid_image(cover) {
                return Err("封面格式或大小不支持".into());
            }
        }
        Ok(())
    }
    pub fn save(
        &self,
        entry: Entry,
        expected: Option<&str>,
        shared: bool,
        remote: Option<&str>,
    ) -> Result<()> {
        self.save_with(entry, expected, shared, remote, |_| Ok(()))
    }
    pub(crate) fn save_with(
        &self,
        entry: Entry,
        expected: Option<&str>,
        shared: bool,
        remote: Option<&str>,
        update: impl FnOnce(&Connection) -> rusqlite::Result<()>,
    ) -> Result<()> {
        Self::validate_entry(&entry)?;
        let id = &entry.item.id;
        if let Some(key) = &entry.version_key {
            if !self.pack_path(key)?.is_file() {
                return Err("素材包缺失".into());
            }
        }
        let body = serde_json::to_string(&entry).map_err(|_| STORAGE)?;
        let mut store = self.lock_store()?;
        let tx = store.db.transaction().map_err(|_| STORAGE)?;
        let old = tx
            .query_row(&format!("{COLUMNS} WHERE id=?1"), [id], query_record)
            .optional()
            .map_err(|_| STORAGE)?;
        if old.as_ref().map(|r| r.revision.as_str()) != expected {
            if old
                .as_ref()
                .is_some_and(|r| r.entry == entry && r.shared == shared)
            {
                return Ok(());
            }
            return Err(CHANGED.into());
        }
        if old.as_ref().is_some_and(|r| r.conflict) {
            return Err("请先处理同步冲突".into());
        }
        let base = remote.or_else(|| old.as_ref().and_then(|r| r.base.as_deref()));
        let revision = Uuid::new_v4().to_string();
        tx.execute("INSERT OR REPLACE INTO records(id,body,revision,shared,dirty,base) VALUES(?1,?2,?3,?4,?5,?6)",
            params![id,body,revision,shared,shared&&remote.is_none(),base]).map_err(|_|STORAGE)?;
        // Preserve legacy imports on the first change of cover, including a sync pull.
        if let Some(previous) = old.as_ref().map(|r| &r.entry) {
            if previous.version_key.is_none()
                && previous.item.original_url.is_none()
                && !same_cover(previous.cover.as_deref(), entry.cover.as_deref())
            {
                if let Some(image) = &previous.cover {
                    tx.execute(
                        "INSERT OR IGNORE INTO originals(id,data) VALUES(?1,?2)",
                        params![id, image],
                    )
                    .map_err(|_| STORAGE)?;
                }
            }
        }
        update(&tx).map_err(|_| STORAGE)?;
        tx.commit().map_err(|_| STORAGE)?;
        if let Some(key) = &entry.version_key {
            store.new_packs.remove(key);
        }
        if let Some(grant) = store.grants.get(id) {
            if entry.trashed || entry.version_key.as_ref() != Some(&grant.version.commit_sha) {
                grant.revoke();
                store.grants.remove(id);
            }
        }
        Ok(())
    }
}
pub fn trusted(window: &WebviewWindow) -> Result<()> {
    if crate::is_gallery(window) {
        Ok(())
    } else {
        Err("无权访问素材库".into())
    }
}

fn image_type(data: &str) -> Option<(&str, &'static str)> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if data.len() > 90 * 1024 * 1024 {
        return None;
    }
    let (mime, raw) = data.split_once(";base64,")?;
    let bytes = STANDARD.decode(raw).ok()?;
    let detected = match bytes.as_slice() {
        b if b.starts_with(b"\x89PNG\r\n\x1a\n") => "data:image/png",
        [255, 216, 255, ..] => "data:image/jpeg",
        b if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") => "data:image/gif",
        b if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") => "data:image/webp",
        _ => return None,
    };
    Some((mime, detected))
}

// A legacy MIME label correction is not a replacement of the original image.
fn same_cover(previous: Option<&str>, next: Option<&str>) -> bool {
    match (previous, next) {
        (Some(a), Some(b)) => {
            a == b
                || matches!(
                    (a.split_once(";base64,"), b.split_once(";base64,")),
                    (Some((_, left)), Some((_, right))) if left == right
                )
        }
        _ => previous == next,
    }
}

// Only use on an existing image or an exported copy. New images must match
// their declared format without any repair.
fn normalize_image_label(data: &mut String) -> Option<bool> {
    let (mime, detected) = image_type(data)?;
    if mime == detected {
        return Some(false);
    }
    if !matches!(
        mime,
        "data:image/gif" | "data:image/png" | "data:image/jpeg" | "data:image/webp"
    ) {
        return None;
    }
    data.replace_range(..mime.len(), detected);
    Some(true)
}

fn valid_image(data: &str) -> bool {
    image_type(data).is_some_and(|(mime, detected)| mime == detected)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    #[serde(flatten)]
    record: Record,
    has_cover: bool,
}
impl From<Record> for Listing {
    fn from(mut record: Record) -> Self {
        let has_cover = record.entry.cover.take().is_some();
        Listing { record, has_cover }
    }
}

#[tauri::command]
pub async fn read_image(
    window: WebviewWindow,
    library: State<'_, Library>,
    id: String,
    revision: String,
    original: bool,
) -> Result<Option<String>> {
    trusted(&window)?;
    library.with_db(|db| {
        db.query_row(
            "SELECT coalesce((SELECT data FROM originals WHERE id=?1 AND ?3),
            json_extract(body,'$.cover')) FROM records WHERE id=?1 AND revision=?2",
            params![id, revision, original],
            |row| row.get(0),
        )
        .optional()
        .map(Option::flatten)
    })
}

#[tauri::command]
pub async fn read_library(window: WebviewWindow, library: State<'_, Library>) -> Result<Snapshot> {
    trusted(&window)?;
    library.snapshot()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOptions {
    original: Option<String>,
    allow_duplicate: bool,
}

#[derive(Deserialize)]
pub struct Component {
    entry: Entry,
    files: Package,
}

#[tauri::command]
pub async fn save_components(
    window: WebviewWindow,
    library: State<'_, Library>,
    confirmation_id: String,
    items: Vec<Component>,
) -> Result<Vec<Listing>> {
    trusted(&window)?;
    insert_components(&library, &confirmation_id, items)
}

fn insert_components(
    lib: &Library,
    confirmation_id: &str,
    items: Vec<Component>,
) -> Result<Vec<Listing>> {
    let confirmation = Uuid::parse_str(confirmation_id).map_err(|_| "请重新确认保存")?;
    if items.is_empty() {
        return Err("请选择要保存的组件".into());
    }
    let mut batch_bytes = 0usize;
    let mut entries = Vec::with_capacity(items.len());
    let mut packs = Vec::with_capacity(items.len());
    for Component { mut entry, files } in items {
        Library::validate_entry(&entry)?;
        if entry.trashed || entry.version_key.is_some() || entry.item.version.is_some() {
            return Err("只能保存新组件".into());
        }
        let bytes = Library::checked_bytes(&files)?;
        batch_bytes = batch_bytes.saturating_add(bytes.len());
        if batch_bytes > 192 * 1024 * 1024 {
            return Err("所选素材合计超过 192 MiB，请分批保存".into());
        }
        let key = hash(&bytes);
        entry.version_key = Some(key.clone());
        packs.push((key, bytes));
        entries.push(entry);
    }
    let receipt = format!("components:{confirmation}");
    let digest = hash(&serde_json::to_vec(&entries).map_err(|_| STORAGE)?);
    crate::sync::with_new_components(lib, |scope| {
        let _writes = lib.pack_write()?;
        let mut store = lib.lock_store()?;
        let Store { db, new_packs, .. } = &mut *store;
        let tx = db.transaction().map_err(|_| STORAGE)?;
        let prior: Option<String> = tx
            .query_row(
                "SELECT value FROM settings WHERE key=?1",
                [&receipt],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| STORAGE)?;
        if prior.as_ref().is_some_and(|value| value != &digest) {
            return Err("组件已更改，请重新确认保存".into());
        }
        let created = prior.is_none();
        let mut listings = Vec::with_capacity(entries.len());
        for entry in entries {
            let id = &entry.item.id;
            if created {
                let body = serde_json::to_string(&entry).map_err(|_| STORAGE)?;
                let inserted = tx.execute("INSERT INTO records(id,body,revision,shared,dirty) VALUES(?1,?2,?3,0,0) ON CONFLICT(id) DO NOTHING",
                    params![id,body,Uuid::new_v4().to_string()]).map_err(|_| STORAGE)?;
                if inserted == 0 {
                    return Err(CHANGED.into());
                }
                if let Some(key) = &scope {
                    tx.execute(
                        "INSERT INTO sync_positions(scope,id) VALUES(?1,?2)",
                        params![key, id],
                    )
                    .map_err(|_| STORAGE)?;
                }
            }
            let record = tx
                .query_row(&format!("{COLUMNS} WHERE id=?1"), [id], query_record)
                .map_err(|_| STORAGE)?;
            if !created && (record.entry.trashed || record.entry.version_key != entry.version_key) {
                return Err(CHANGED.into());
            }
            listings.push(Listing::from(record));
        }
        if created {
            tx.execute(
                "INSERT INTO settings(key,value) VALUES(?1,?2)",
                params![receipt, digest],
            )
            .map_err(|_| STORAGE)?;
            for (key, bytes) in &packs {
                lib.stage_bytes(key, bytes, Some(new_packs))?;
            }
        }
        tx.commit().map_err(|_| STORAGE)?;
        for (key, _) in packs {
            new_packs.remove(&key);
        }
        Ok((listings, created))
    })
}

#[tauri::command]
pub async fn save_record(
    window: WebviewWindow,
    library: State<'_, Library>,
    entry: Entry,
    files: Option<Package>,
    expected: Option<String>,
    local_only: Option<bool>,
    import: Option<ImportOptions>,
) -> Result<Listing> {
    trusted(&window)?;
    save_entry(
        &library,
        entry,
        files,
        expected,
        local_only.unwrap_or(false),
        import,
    )
}

fn save_entry(
    library: &Library,
    mut entry: Entry,
    files: Option<Package>,
    expected: Option<String>,
    local_only: bool,
    import: Option<ImportOptions>,
) -> Result<Listing> {
    let id = entry.item.id.clone();
    let allow_duplicate = import
        .as_ref()
        .is_none_or(|options| options.allow_duplicate);
    let original = import.and_then(|options| options.original);
    let old = library.lookup(&id)?;
    if let Some(image) = original.as_ref() {
        if old.is_some() || files.is_some() || !valid_image(image) || entry.cover.is_none() {
            return Err("原图格式或大小不支持".into());
        }
    }
    let package = files
        .map(|pack| Library::checked_bytes(&pack))
        .transpose()?;
    entry.version_key = match &package {
        Some(bytes) => Some(hash(bytes)),
        None => old.as_ref().and_then(|r| r.entry.version_key.clone()),
    };
    if let Some(old) = old.as_ref() {
        if entry.cover.is_none() {
            entry.cover.clone_from(&old.entry.cover);
        }
        let mut unchanged = old.entry.clone();
        unchanged.item.favorite = entry.item.favorite;
        unchanged.trashed = entry.trashed;
        entry.item.last_edited = if entry != unchanged {
            crate::catalog::utc_now()
        } else {
            old.entry.item.last_edited.clone()
        };
        if entry.cover == old.entry.cover {
            if let Some(cover) = &mut entry.cover {
                normalize_image_label(cover).ok_or("封面格式或大小不支持")?;
            }
        }
    } else if !allow_duplicate {
        let repeated = library.with_db(|db| {
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM records r LEFT JOIN originals o ON r.id=o.id
             WHERE NOT coalesce(json_extract(body,'$.trashed'),0) AND (
             json_extract(body,'$.versionKey')=?1 OR json_extract(body,'$.originalUrl')=?2 OR
             coalesce(o.data,json_extract(body,'$.cover'))=?3))",
                params![entry.version_key, entry.item.original_url, original],
                |row| row.get::<_, bool>(0),
            )
        })?;
        if repeated {
            return Err("duplicate-asset".into());
        }
    }
    let _writes = if let (Some(bytes), Some(key)) = (package, &entry.version_key) {
        let writes = library.pack_write()?;
        library.stage_bytes(key, &bytes, Some(&mut library.lock_store()?.new_packs))?;
        Some(writes)
    } else {
        None
    };
    crate::sync::save_local_with_image(
        library,
        entry,
        expected.as_deref(),
        local_only,
        original.as_deref(),
    )?;
    library
        .lookup(&id)?
        .map(Listing::from)
        .ok_or_else(|| CHANGED.into())
}
#[tauri::command]
pub async fn read_package(
    window: WebviewWindow,
    library: State<'_, Library>,
    id: String,
    version_key: String,
) -> Result<Package> {
    trusted(&window)?;
    let grant = library.grant(&id, &version_key).ok_or(CHANGED)?;
    let pack = library.pack(&version_key)?;
    if !grant.is_valid() {
        return Err(CHANGED.into());
    }
    Ok(pack)
}
#[tauri::command]
pub async fn preview_draft(
    window: WebviewWindow,
    library: State<'_, Library>,
    studio: State<'_, Studio>,
    files: Package,
) -> Result<PreviewTicket> {
    trusted(&window)?;
    preview_files(&library, &studio, files).await
}

pub(crate) async fn preview_files(
    library: &Library,
    studio: &Studio,
    files: Package,
) -> Result<PreviewTicket> {
    let bytes = Library::checked_bytes(&files)?;
    let mut stage = tempfile::NamedTempFile::new_in(&library.root).map_err(|_| STORAGE)?;
    stage.write_all(&bytes).map_err(|_| STORAGE)?;
    let grant = AuthorizedAsset::installed("draft", &hash(&bytes), stage.path().to_owned());
    studio
        .previews
        .open(grant, None, false)
        .await
        .map_err(|_| "草稿无法在离线预览中运行".into())
}
fn draft_slot(key: &str) -> bool {
    key.strip_prefix("draft:")
        .is_some_and(|id| Uuid::parse_str(id).is_ok())
}

fn client_setting(key: &str) -> bool {
    matches!(
        key,
        "agent"
            | "draft"
            | "examples"
            | "taste"
            | "composer"
            | "entryArtworkRemoved"
            | "galleryView"
    ) || draft_slot(key)
}

const DRAFT_LIMIT: usize = 64 * 1024 * 1024;
const SETTING_LIMIT: usize = 8 * 1024 * 1024;

fn is_draft(key: &str) -> bool {
    key == "draft" || draft_slot(key)
}

// A separate counter lets typing advance the same revision as a full save
// without reading or rewriting the artwork. Both updates share one transaction.
fn advance_draft_revision(tx: &rusqlite::Transaction<'_>, key: &str, revision: i64) -> Result<()> {
    let counter = format!("revision:{key}");
    let current: i64 = tx
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM settings WHERE key=?1",
            [&counter],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| STORAGE)?
        .unwrap_or_default();
    if current.checked_add(1) != Some(revision) {
        return Err("草稿已更新，请重新打开后再操作".into());
    }
    tx.execute(
        "INSERT OR REPLACE INTO settings VALUES (?1,?2)",
        params![counter, revision],
    )
    .map_err(|_| STORAGE)?;
    Ok(())
}

fn store_draft(library: &Library, key: &str, value: &str) -> Result<()> {
    if value.len() > DRAFT_LIMIT {
        return Err("草稿超过 64 MB，原稿已保留".into());
    }
    let revision = if !value.is_empty() {
        let draft: serde_json::Value = serde_json::from_str(value).map_err(|_| "草稿格式无效")?;
        if !draft["versions"].as_array().is_some_and(|versions| {
            versions
                .iter()
                .all(|v| v["html"].is_string() && v["id"].is_string())
        }) {
            return Err("草稿格式无效".into());
        }
        Some(draft["revision"].as_i64().ok_or("草稿修订号无效")?)
    } else {
        None
    };
    let mut store = library.lock_store()?;
    let tx = store.db.transaction().map_err(|_| STORAGE)?;
    if let Some(revision) = revision {
        advance_draft_revision(&tx, key, revision)?;
    } else {
        tx.execute(
            "DELETE FROM settings WHERE key=?1",
            [format!("revision:{key}")],
        )
        .map_err(|_| STORAGE)?;
    }
    tx.execute(
        "DELETE FROM settings WHERE key=?1",
        [format!("brief:{key}")],
    )
    .map_err(|_| STORAGE)?;
    if value.is_empty() {
        tx.execute(
            "DELETE FROM settings WHERE key IN (?1, ?2)",
            params![key, format!("continuity:{key}")],
        )
        .map_err(|_| STORAGE)?;
    } else {
        tx.execute(
            "INSERT OR REPLACE INTO settings VALUES (?1,?2)",
            params![key, value],
        )
        .map_err(|_| STORAGE)?;
    }
    tx.commit().map_err(|_| STORAGE.into())
}

#[tauri::command]
pub async fn save_draft_brief(
    window: WebviewWindow,
    library: State<'_, Library>,
    key: String,
    brief: String,
    revision: i64,
) -> Result<()> {
    trusted(&window)?;
    if !is_draft(&key) || brief.len() > SETTING_LIMIT {
        return Err("草稿输入无效".into());
    }
    let mut store = library.lock_store()?;
    let tx = store.db.transaction().map_err(|_| STORAGE)?;
    advance_draft_revision(&tx, &key, revision)?;
    let written = tx.execute(
        "INSERT OR REPLACE INTO settings SELECT ?1,?2 WHERE EXISTS (SELECT 1 FROM settings WHERE key=?3)",
        params![format!("brief:{key}"), brief, key],
    ).map_err(|_| STORAGE)?;
    if written == 0 {
        return Err("草稿已不存在".into());
    }
    tx.commit().map_err(|_| STORAGE.into())
}

#[tauri::command]
pub async fn save_setting(
    window: WebviewWindow,
    library: State<'_, Library>,
    key: String,
    value: String,
) -> Result<()> {
    trusted(&window)?;
    if is_draft(&key) {
        return store_draft(&library, &key, &value);
    }
    if !client_setting(&key) || value.len() > SETTING_LIMIT {
        return Err("设置无效".into());
    }
    library.set(&key, &value)
}
#[tauri::command]
pub async fn read_setting(
    window: WebviewWindow,
    library: State<'_, Library>,
    key: String,
) -> Result<Option<String>> {
    trusted(&window)?;
    read_client_setting(&library, &key)
}

fn read_client_setting(library: &Library, key: &str) -> Result<Option<String>> {
    if key == "deck" {
        let store = library.lock_store()?;
        // json_each returns bare text for string elements. Reject a broken slot
        // before any nested json_extract can abort the whole directory query.
        let mut query = store.db.prepare(
            "SELECT key, CASE WHEN json_valid(value) THEN
                CASE WHEN json_type(value,'$.versions') = 'array'
                    AND coalesce(json_type(value,'$.linkReferences'),'array') = 'array'
                    AND NOT EXISTS (SELECT 1 FROM json_each(settings.value,'$.versions') v WHERE v.type <> 'object')
                    AND NOT EXISTS (SELECT 1 FROM json_each(settings.value,'$.linkReferences') link WHERE link.type <> 'object')
                THEN
                json_object(
                    'name', coalesce(json_extract(value,'$.name'),''),
                    'label', coalesce(json_extract(value,'$.reference.label'),json_extract(value,'$.linkReferences[0].reference.label'),substr(json_extract(value,'$.turns[0].brief'),1,30),''),
                    'modified', coalesce(json_extract(value,'$.modified'),0),
                    'version', coalesce((
                        SELECT json_extract(v.value,'$.number') FROM json_each(settings.value,'$.versions') v
                        WHERE json_extract(v.value,'$.id')=json_extract(settings.value,'$.selectedVersionId')
                    ),json_extract(value,'$.versions[#-1].number'),json_array_length(value,'$.versions')),
                    'frames', coalesce(json_array_length(value,'$.reference.frames'),0) + coalesce((
                        SELECT sum(json_array_length(link.value,'$.reference.frames')) FROM json_each(settings.value,'$.linkReferences') link
                    ),0),
                    'source', json_type(value,'$.reference.source') = 'text' OR EXISTS (
                        SELECT 1 FROM json_each(settings.value,'$.linkReferences') link WHERE json_type(link.value,'$.reference.source') = 'text'
                    ),
                    'gallery', json_extract(value,'$.gallery.id'),
                    'variant', json_extract(value,'$.gallery.variant'),
                    'empty', json_array_length(value,'$.versions') = 0
                        AND coalesce(json_array_length(value,'$.turns'),0) = 0
                        AND coalesce(json_type(value,'$.reference'),'null') = 'null'
                        AND coalesce(json_type(value,'$.unassignedReference'),'null') = 'null'
                        AND NOT EXISTS (SELECT 1 FROM json_each(settings.value,'$.linkReferences') link
                            WHERE json_array_length(link.value,'$.reference.frames') > 0)
                ) END END
             FROM settings WHERE (key='draft' OR key GLOB 'draft:*') AND value<>'' ORDER BY rowid DESC",
        ).map_err(|_| STORAGE)?;
        let mut entries = Vec::new();
        let mut rows = query.query([]).map_err(|_| STORAGE)?;
        while let Some(row) = rows.next().map_err(|_| STORAGE)? {
            let key: String = row.get(0).map_err(|_| STORAGE)?;
            let summary: Option<String> = row.get(1).map_err(|_| STORAGE)?;
            let data =
                summary.and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok());
            entries.push(serde_json::json!({ "key": key, "summary": data }));
        }
        return Ok(Some(serde_json::json!({ "entries": entries }).to_string()));
    }
    if !client_setting(key) {
        return Err("设置无效".into());
    }
    if is_draft(key) {
        let store = library.lock_store()?;
        return store.db.query_row(
            "SELECT CASE WHEN b.value IS NULL THEN d.value ELSE json_set(d.value, '$.brief', b.value,
                '$.revision', coalesce(CAST(r.value AS INTEGER),0)) END
             FROM settings d LEFT JOIN settings b ON b.key=?2 LEFT JOIN settings r ON r.key=?3 WHERE d.key=?1",
            params![key, format!("brief:{key}"), format!("revision:{key}")], |r| r.get(0),
        ).optional().map_err(|_| STORAGE.into());
    }
    library.setting(key)
}

#[tauri::command]
pub async fn export_package(
    window: WebviewWindow,
    library: State<'_, Library>,
    id: String,
    version_key: String,
) -> Result<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use tauri::Manager;
    let folder = window.path().download_dir().map_err(|_| "找不到下载目录")?;
    trusted(&window)?;
    let grant = library.grant(&id, &version_key).ok_or(CHANGED)?;
    let entry = library.lookup(&id)?.ok_or(CHANGED)?.entry;
    let path = library.pack_path(&version_key)?;
    tauri::async_runtime::spawn_blocking(move || {
        let files =
            asset_preview::read_package(&path, &version_key).map_err(|_| "素材包缺失或损坏")?;
        let temp = tempfile::NamedTempFile::new_in(&folder).map_err(|_| STORAGE)?;
        let mut zip = zip::ZipWriter::new(temp);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, data) in files {
            zip.start_file(name, options).map_err(|_| STORAGE)?;
            zip.write_all(&STANDARD.decode(data).map_err(|_| STORAGE)?)
                .map_err(|_| STORAGE)?;
        }
        let file = zip.finish().map_err(|_| STORAGE)?;
        if !grant.is_valid() {
            return Err(CHANGED.to_string());
        }
        let label: String = entry
            .item
            .name
            .chars()
            .take(64)
            .map(|c| {
                if c.is_control() || "<>:\"/\\|?*".contains(c) {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let first = folder.join(format!("{}-{}.zip", label, &version_key[..8]));
        let dest = if first.exists() {
            folder.join(format!(
                "{}-{}-{}.zip",
                label,
                &version_key[..8],
                Uuid::new_v4().simple()
            ))
        } else {
            first
        };
        file.persist_noclobber(&dest).map_err(|_| STORAGE)?;
        Ok(dest.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| STORAGE)?
}

#[tauri::command]
pub async fn capture_studio(window: WebviewWindow) -> Result<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use webview2_com::{
        CapturePreviewCompletedHandler,
        Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
    };
    use windows::Win32::System::Com::{
        StructuredStorage::CreateStreamOnHGlobal, STREAM_SEEK_END, STREAM_SEEK_SET,
    };
    trusted(&window)?;
    let (send, receive) = tokio::sync::oneshot::channel();
    // WebView2 and the capture stream belong to the UI apartment.
    window
        .with_webview(move |handle| unsafe {
            let Ok(web) = handle.controller().CoreWebView2() else {
                return;
            };
            let Ok(stream) = CreateStreamOnHGlobal(Default::default(), true) else {
                return;
            };
            let buffer = stream.clone();
            let completed = CapturePreviewCompletedHandler::create(Box::new(move |status| {
                status?;
                let mut length = 0;
                buffer.Seek(0, STREAM_SEEK_END, Some(&mut length))?;
                if length == 0 || length > 32 * 1024 * 1024 {
                    return Ok(());
                }
                buffer.Seek(0, STREAM_SEEK_SET, None)?;
                let mut image = vec![0u8; length as usize];
                let mut read = 0;
                buffer
                    .Read(image.as_mut_ptr().cast(), length as u32, Some(&mut read))
                    .ok()?;
                if read as u64 == length {
                    let _ = send.send(image);
                }
                Ok(())
            }));
            let _ = web.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                &stream,
                &completed,
            );
        })
        .map_err(|_| "无法读取预览画面")?;
    let bytes = tokio::time::timeout(std::time::Duration::from_secs(5), receive)
        .await
        .map_err(|_| "取帧超时")?
        .map_err(|_| "取帧失败")?;
    Ok(format!("data:image/png;base64,{}", STANDARD.encode(bytes)))
}
