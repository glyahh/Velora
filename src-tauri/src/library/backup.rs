use super::{draft_slot, hash, trusted, valid_image, Entry, Library, Result, STORAGE};
use rfd::{AsyncMessageDialog, MessageButtons, MessageDialogResult};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs::File,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{Manager, State, WebviewWindow};
use tempfile::NamedTempFile;
use time::{macros::format_description, OffsetDateTime};
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const INVALID: &str = "备份损坏或版本不受支持";
const SYNC: &str = "请先关闭同步再恢复";
const INDEX: &str = "velora-v1.json";
const MIB: usize = 1024 * 1024;

#[derive(Serialize, Deserialize)]
enum Item {
    Record(String),
    Original(String),
    Pack(String),
    Setting(String),
}

impl Item {
    fn limit(&self) -> usize {
        match self {
            Self::Record(_) => 16 * MIB,
            Self::Original(_) => 90 * MIB,
            Self::Pack(_) => 192 * MIB,
            Self::Setting(key) if key == "draft" || draft_slot(key) => 64 * MIB,
            Self::Setting(_) => 8 * MIB,
        }
    }
}

fn draft_owner(key: &str) -> &str {
    key.strip_prefix("brief:")
        .or_else(|| key.strip_prefix("revision:"))
        .unwrap_or(key)
}

fn portable(key: &str) -> bool {
    matches!(
        key,
        "examples" | "taste" | "composer" | "entryArtworkRemoved" | "galleryView"
    ) || draft_owner(key) == "draft"
        || draft_slot(draft_owner(key))
}

fn write_blob(zip: &mut ZipWriter<File>, name: &str, data: &[u8]) -> Result<()> {
    zip.start_file(
        name,
        SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
    )
    .map_err(|_| STORAGE)?;
    zip.write_all(data).map_err(|_| STORAGE.into())
}

// The same SQLite transaction covers records, drafts and preferences. Packs are immutable by hash.
fn snapshot(lib: &Library, db: &Connection, folder: &Path) -> Result<PathBuf> {
    let file = NamedTempFile::new_in(folder).map_err(|_| STORAGE)?;
    let mut zip = ZipWriter::new(file.reopen().map_err(|_| STORAGE)?);
    let mut index = Vec::new();
    let mut add = |item: Item, bytes: &[u8]| -> Result<()> {
        if bytes.len() > item.limit() {
            return Err("备份项目过大".into());
        }
        write_blob(&mut zip, &index.len().to_string(), bytes)?;
        index.push((item, hash(bytes)));
        Ok(())
    };
    let mut packs = HashSet::new();
    let rows = |sql: &str, visit: &mut dyn FnMut(String, String) -> Result<()>| -> Result<()> {
        let mut query = db.prepare(sql).map_err(|_| STORAGE)?;
        let mut rows = query.query([]).map_err(|_| STORAGE)?;
        while let Some(row) = rows.next().map_err(|_| STORAGE)? {
            visit(
                row.get(0).map_err(|_| STORAGE)?,
                row.get(1).map_err(|_| STORAGE)?,
            )?;
        }
        Ok(())
    };
    rows(
        "SELECT id,body FROM records ORDER BY rowid",
        &mut |id, value| {
            let mut entry: Entry = serde_json::from_str(&value).map_err(|_| STORAGE)?;
            if let Some(key) = entry.version_key {
                if packs.insert(key.clone()) {
                    let bytes = Library::checked_bytes(&lib.pack(&key)?)?;
                    if hash(&bytes) != key {
                        return Err(INVALID.into());
                    }
                    add(Item::Pack(key), &bytes)?;
                }
            }
            if let Some(cover) = &mut entry.cover {
                if super::normalize_image_label(cover).ok_or(INVALID)? {
                    let mut body: serde_json::Value =
                        serde_json::from_str(&value).map_err(|_| STORAGE)?;
                    body["cover"] = serde_json::Value::String(std::mem::take(cover));
                    return add(
                        Item::Record(id),
                        &serde_json::to_vec(&body).map_err(|_| STORAGE)?,
                    );
                }
            }
            add(Item::Record(id), value.as_bytes())
        },
    )?;
    if db.table_exists(None, "originals").map_err(|_| STORAGE)? {
        rows(
            "SELECT id,data FROM originals INNER JOIN records USING(id)",
            &mut |id, mut value| {
                super::normalize_image_label(&mut value).ok_or(INVALID)?;
                add(Item::Original(id), value.as_bytes())
            },
        )?;
    }
    rows(
        "SELECT key,value FROM settings ORDER BY rowid",
        &mut |key, value| {
            if portable(&key) {
                add(Item::Setting(key), value.as_bytes())?;
            }
            Ok(())
        },
    )?;
    let data = serde_json::to_vec(&index).map_err(|_| STORAGE)?;
    if data.len() > 16 * MIB {
        return Err("备份目录过大".into());
    }
    write_blob(&mut zip, INDEX, &data)?;
    zip.finish()
        .map_err(|_| STORAGE)?
        .sync_all()
        .map_err(|_| STORAGE)?;
    // Never publish an archive which this version cannot reopen.
    let mut saved = ZipArchive::new(file.reopen().map_err(|_| STORAGE)?).map_err(|_| INVALID)?;
    validate(lib, &mut saved)?;
    drop(saved);
    let stamp = OffsetDateTime::now_local()
        .map_err(|_| "无法读取系统时区")?
        .format(format_description!(
            "[year][month][day]-[hour][minute][second]"
        ))
        .map_err(|_| STORAGE)?;
    let path = folder.join(format!("Velora-{stamp}-{}.zip", Uuid::new_v4()));
    file.persist_noclobber(&path).map_err(|_| STORAGE)?;
    Ok(path)
}

fn blob(zip: &mut ZipArchive<File>, name: &str, limit: usize) -> Result<Vec<u8>> {
    let file = zip.by_name(name).map_err(|_| INVALID)?;
    if file.compression() != CompressionMethod::Stored || file.size() > limit as u64 {
        return Err(INVALID.into());
    }
    let mut data = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| INVALID)?;
    if data.len() > limit {
        return Err(INVALID.into());
    }
    Ok(data)
}

fn checked(zip: &mut ZipArchive<File>, i: usize, item: &Item, digest: &str) -> Result<Vec<u8>> {
    let data = blob(zip, &i.to_string(), item.limit())?;
    if hash(&data) != digest {
        return Err(INVALID.into());
    }
    Ok(data)
}

fn validate(lib: &Library, zip: &mut ZipArchive<File>) -> Result<Vec<(Item, String)>> {
    let index: Vec<(Item, String)> =
        serde_json::from_slice(&blob(zip, INDEX, 16 * MIB)?).map_err(|_| INVALID)?;
    if zip.len() != index.len() + 1 {
        return Err(INVALID.into());
    }
    let mut records = HashSet::new();
    let mut packs = HashSet::new();
    let mut seen = HashSet::new();
    for (i, (item, digest)) in index.iter().enumerate() {
        let data = checked(zip, i, item, digest)?;
        let text = std::str::from_utf8(&data).map_err(|_| INVALID)?;
        let key = match item {
            Item::Record(id) => {
                let entry: Entry = serde_json::from_str(text).map_err(|_| INVALID)?;
                if entry.item.id != *id
                    || Library::validate_entry(&entry).is_err()
                    || entry
                        .version_key
                        .as_ref()
                        .is_some_and(|k| !packs.contains(k))
                {
                    return Err(INVALID.into());
                }
                records.insert(id);
                id
            }
            Item::Original(id) if records.contains(id) && valid_image(text) => id,
            Item::Pack(key) if key == digest => {
                let pack = serde_json::from_slice(&data).map_err(|_| INVALID)?;
                if Library::checked_bytes(&pack)? != data {
                    return Err(INVALID.into());
                }
                lib.pack_path(key)?;
                packs.insert(key);
                key
            }
            Item::Setting(key) if portable(key) => key,
            _ => return Err(INVALID.into()),
        };
        if !seen.insert((std::mem::discriminant(item), key)) {
            return Err(INVALID.into());
        }
    }
    Ok(index)
}

fn require_off(db: &Connection) -> Result<()> {
    let control: Option<String> = db
        .query_row(
            "SELECT value FROM settings WHERE key='syncControlV2'",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    if let Some(json) = control {
        let state: serde_json::Value = serde_json::from_str(&json).map_err(|_| SYNC)?;
        if state["enabled"] != false {
            return Err(SYNC.into());
        }
    }
    Ok(())
}

fn restore(lib: &Library, path: &Path, folder: &Path) -> Result<usize> {
    let mut zip = ZipArchive::new(File::open(path).map_err(|_| INVALID)?).map_err(|_| INVALID)?;
    let index = validate(lib, &mut zip)?;
    let _writes = lib.pack_write()?;
    let mut store = lib.lock_store()?;
    let super::Store { db, new_packs, .. } = &mut *store;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| STORAGE)?;
    require_off(&tx)?;
    snapshot(lib, &tx, folder)?;
    let mut count = 0;
    // A brief belongs to its draft. Never graft a restored prompt onto a local draft.
    let existing_drafts = {
        let mut query = tx.prepare("SELECT key FROM settings WHERE key='draft' OR key GLOB 'draft:*' OR key GLOB 'brief:draft*' OR key GLOB 'revision:draft*'").map_err(|_| STORAGE)?;
        let rows = query
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|_| STORAGE)?;
        rows.collect::<rusqlite::Result<HashSet<_>>>()
            .map_err(|_| STORAGE)?
    };
    let mut needed = HashSet::new();
    for (i, (item, digest)) in index.iter().enumerate() {
        if matches!(item, Item::Pack(_)) {
            continue;
        }
        let bytes = checked(&mut zip, i, item, digest)?;
        let text = std::str::from_utf8(&bytes).map_err(|_| INVALID)?;
        match item {
            Item::Pack(_) => unreachable!(),
            Item::Record(id) => {
                let inserted = tx
                    .execute(
                        "INSERT INTO records(id,body,revision,shared,dirty) \
                     VALUES(?1,?2,?3,0,0) ON CONFLICT(id) DO NOTHING",
                        params![id, text, Uuid::new_v4().to_string()],
                    )
                    .map_err(|_| STORAGE)?;
                if inserted != 0 {
                    let entry: Entry = serde_json::from_str(text).map_err(|_| INVALID)?;
                    if let Some(key) = entry.version_key {
                        needed.insert(key);
                    }
                    count += inserted;
                }
            }
            Item::Original(id) => {
                count += tx
                    .execute(
                        "INSERT INTO originals(id,data) VALUES(?1,?2) ON CONFLICT(id) DO NOTHING",
                        params![id, text],
                    )
                    .map_err(|_| STORAGE)?;
            }
            Item::Setting(key) => {
                let slot = draft_owner(key);
                if existing_drafts.contains(slot)
                    || existing_drafts.contains(&format!("brief:{slot}"))
                    || existing_drafts.contains(&format!("revision:{slot}"))
                {
                    continue;
                }
                count += tx
                    .execute(
                        "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO NOTHING",
                        params![key, text],
                    )
                    .map_err(|_| STORAGE)?;
            }
        }
    }
    // The archive was validated in full. Only materialize packs for newly
    // inserted records, after resolving conflicts with the current library.
    for (i, (item, digest)) in index.iter().enumerate() {
        if let Item::Pack(key) = item {
            if needed.contains(key) {
                if lib.pack_path(key)?.try_exists().map_err(|_| STORAGE)? {
                    lib.pack(key)?;
                } else {
                    let bytes = checked(&mut zip, i, item, digest)?;
                    lib.stage_bytes(key, &bytes, Some(new_packs))?;
                }
            }
        }
    }
    tx.commit().map_err(|_| STORAGE)?;
    for key in needed {
        new_packs.remove(&key);
    }
    Ok(count)
}

#[tauri::command]
pub(crate) async fn backup_library(
    window: WebviewWindow,
    library: State<'_, Library>,
) -> Result<PathBuf> {
    trusted(&window)?;
    let folder = window.path().download_dir().map_err(|_| STORAGE)?;
    let store = library.lock_store()?;
    let tx = store.db.unchecked_transaction().map_err(|_| STORAGE)?;
    snapshot(&library, &tx, &folder)
}

#[tauri::command]
pub(crate) async fn restore_library(
    window: WebviewWindow,
    library: State<'_, Library>,
) -> Result<usize> {
    trusted(&window)?;
    if require_off(&library.lock_store()?.db).is_err() {
        AsyncMessageDialog::new()
            .set_parent(&window)
            .set_title("恢复备份")
            .set_description(SYNC)
            .show()
            .await;
        return Err("已取消".into());
    }
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title("选择可信的 Velora 备份")
        .add_filter("Velora", &["zip"])
        .pick_file()
        .await
        .ok_or("已取消")?;
    let folder = window.path().download_dir().map_err(|_| STORAGE)?;
    if AsyncMessageDialog::new().set_parent(&window).set_title("恢复备份")
        .set_description("从可信备份补齐缺失的素材、原图、草稿和偏好。恢复前会在下载目录备份当前资料，恢复后重新载入窗口。")
        .set_buttons(MessageButtons::OkCancel).show().await != MessageDialogResult::Ok {
        return Err("已取消".into());
    }
    let count = {
        let _sync = library.sync_lock.lock().await;
        restore(&library, picked.path(), &folder)?
    };
    let message = if count == 0 {
        "本机没有缺失的项目".into()
    } else {
        format!("已补齐 {count} 项，已有内容保持不变")
    };
    AsyncMessageDialog::new()
        .set_parent(&window)
        .set_title("恢复完成")
        .set_description(message)
        .show()
        .await;
    Ok(count)
}
#[tauri::command]
pub(crate) async fn library_usage(
    window: WebviewWindow,
    library: State<'_, Library>,
) -> Result<u64> {
    trusted(&window)?;
    let mut bytes = 0;
    for dir in [&library.root, &library.root.join("packs")] {
        for entry in dir.read_dir().map_err(|_| STORAGE)? {
            let entry = entry.map_err(|_| STORAGE)?;
            match entry.metadata() {
                Ok(meta) if meta.is_file() => bytes += meta.len(),
                Ok(_) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(_) => return Err(STORAGE.into()),
            }
        }
    }
    Ok(bytes)
}
