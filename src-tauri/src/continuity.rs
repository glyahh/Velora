//! Explicit local notes and the exact adopted document to continue editing.
//! The settings keys are private to this module. Neither the portable settings
//! allowlist nor the record sync protocol includes them.
use crate::library::{trusted, Library};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use tauri::{State, WebviewWindow};
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;

const PERSONAL: &str = "continuity:personal";
const STALE: &str = "取舍或采用稿已更新，请重新确认";
const MISSING: &str = "未找到可续改的已保存版本";
const INVALID: &str = "取舍记录无效，请重新打开";
const STORAGE: &str = "无法读写本机取舍";
const LIMIT: usize = 4096;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Base {
    slot: String,
    version_id: String,
    source_sha256: String,
    root_sha256: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Note {
    revision: Option<String>,
    text: String,
    enabled: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    root: Option<String>,
    note: Note,
}

#[derive(Serialize)]
pub struct Snapshot {
    base: Option<Base>,
    personal: Note,
    project: Option<Note>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    Personal,
    Project,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    scope: Scope,
    base: Option<Base>,
    expected: Option<String>,
    text: String,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PersonalEdit {
    expected: Option<String>,
    text: String,
}

pub(crate) fn save_personal(tx: &rusqlite::Transaction<'_>, edit: PersonalEdit) -> Result<Note> {
    update(
        tx,
        Change {
            scope: Scope::Personal,
            base: None,
            expected: edit.expected,
            text: edit.text,
            enabled: false,
        },
    )
}

// Missing revision means deliberately omit this part, regardless of its
// persisted enabled flag. A revision cannot be reused after an edit or clear.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    #[serde(skip_serializing_if = "Option::is_none")]
    replay: Option<Base>,
    base: Option<Base>,
    personal: Option<String>,
    project: Option<String>,
}

impl Grant {
    pub(crate) fn has_base(&self) -> bool {
        self.base.is_some()
    }
}

#[derive(Serialize)]
pub struct Materials {
    source: String,
    examples: String,
}

#[derive(Deserialize)]
struct Version {
    id: String,
    html: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Draft {
    versions: Vec<Version>,
    #[serde(default, deserialize_with = "selected")]
    selected_version_id: Option<String>,
}

// Only omission, not an explicit invalid value, selects the pre-selection
// draft format. This mirrors selectedVersion() in drafts.ts.
fn selected<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

fn transaction<T>(library: &Library, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
    library.with_db(|db| {
        let tx = db.unchecked_transaction()?;
        let value = f(&tx);
        if value.is_ok() {
            tx.commit()?;
        }
        Ok(value)
    })?
}

fn value(db: &Connection, key: &str) -> Result<Option<String>> {
    db.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
        r.get(0)
    })
    .optional()
    .map_err(|_| STORAGE.into())
}

fn adopted(db: &Connection, slot: &str) -> Result<(Base, String)> {
    version_at(db, slot, None)
}

fn version_at(db: &Connection, slot: &str, requested: Option<&str>) -> Result<(Base, String)> {
    if slot != "draft"
        && !slot
            .strip_prefix("draft:")
            .is_some_and(|id| Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id))
    {
        return Err(MISSING.into());
    }
    let raw = value(db, slot)?.ok_or(MISSING)?;
    let mut draft: Draft = serde_json::from_str(&raw).map_err(|_| MISSING)?;
    let mut ids = HashSet::new();
    if draft
        .versions
        .iter()
        .any(|v| v.id.is_empty() || !ids.insert(&v.id))
    {
        return Err(MISSING.into());
    }
    let first = draft.versions.first().ok_or(MISSING)?;
    let i = match requested.or(draft.selected_version_id.as_deref()) {
        Some(id) => draft
            .versions
            .iter()
            .position(|v| v.id == id)
            .ok_or(MISSING)?,
        None => draft.versions.len() - 1,
    };
    // The legacy "draft" slot may be reused. Bind project notes to the
    // original work as well as its slot, not to a mutable title or the model.
    let root = Sha256::new()
        .chain_update(Sha256::digest(first.id.as_bytes()))
        .chain_update(first.html.as_bytes())
        .finalize();
    let v = draft.versions.swap_remove(i);
    if v.html.trim().is_empty() {
        return Err(MISSING.into());
    }
    Ok((
        Base {
            slot: slot.into(),
            version_id: v.id,
            source_sha256: format!("{:x}", Sha256::digest(v.html.as_bytes())),
            root_sha256: format!("{root:x}"),
        },
        v.html,
    ))
}

fn current(db: &Connection, base: &Base) -> Result<String> {
    let (saved, source) = adopted(db, &base.slot)?;
    if &saved != base {
        return Err(STALE.into());
    }
    Ok(source)
}

fn key(base: Option<&Base>) -> String {
    base.map_or_else(|| PERSONAL.to_owned(), |b| format!("continuity:{}", b.slot))
}

fn valid(text: &str, enabled: bool) -> bool {
    text.len() <= LIMIT
        && (!enabled || !text.trim().is_empty())
        && !text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
}

fn load(db: &Connection, base: Option<&Base>) -> Result<Note> {
    let Some(raw) = value(db, &key(base))? else {
        return Ok(Note::default());
    };
    let data: Stored = serde_json::from_str(&raw).map_err(|_| INVALID)?;
    if data.root.as_ref() != base.map(|b| &b.root_sha256) {
        return Ok(Note::default());
    }
    if !valid(&data.note.text, data.note.enabled)
        || !data
            .note
            .revision
            .as_ref()
            .is_some_and(|r| Uuid::parse_str(r).is_ok())
    {
        return Err(INVALID.into());
    }
    Ok(data.note)
}

fn snapshot(db: &Connection, slot: Option<&str>) -> Result<Snapshot> {
    let base = slot.map(|s| adopted(db, s).map(|(b, _)| b)).transpose()?;
    let project = base.as_ref().map(|b| load(db, Some(b))).transpose()?;
    Ok(Snapshot {
        base,
        project,
        personal: load(db, None)?,
    })
}

fn update(db: &Connection, change: Change) -> Result<Note> {
    let base = match (change.scope, change.base.as_ref()) {
        (Scope::Personal, None) => None,
        (Scope::Project, Some(b)) => {
            current(db, b)?;
            Some(b)
        }
        _ => return Err(INVALID.into()),
    };
    let text = change.text.trim();
    if !valid(text, change.enabled) {
        return Err("请检查取舍内容与启用状态，每项最多 4096 字节".into());
    }
    if load(db, base)?.revision != change.expected {
        return Err(STALE.into());
    }
    // A clear replaces the text with an empty disabled revision. A late
    // first-save request with expected=null must not restore a deleted note.
    let data = Stored {
        root: base.map(|b| b.root_sha256.clone()),
        note: Note {
            revision: Some(Uuid::new_v4().to_string()),
            text: text.to_owned(),
            enabled: change.enabled,
        },
    };
    let body = serde_json::to_string(&data).map_err(|_| INVALID)?;
    db.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2)
           ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key(base), body],
    )
    .map_err(|_| STORAGE)?;
    Ok(data.note)
}

fn prepare(db: &Connection, grant: &Grant) -> Result<Materials> {
    let base = grant.base.as_ref();
    if grant.project.is_some() && base.is_none() {
        return Err(INVALID.into());
    }
    let source = base
        .map(|b| current(db, b))
        .transpose()?
        .unwrap_or_default();
    // Replaying a turn reads its original version without changing the adopted one.
    let source = if let Some(replay) = &grant.replay {
        let anchor = base.ok_or(INVALID)?;
        if replay.slot != anchor.slot || replay.root_sha256 != anchor.root_sha256 {
            return Err(STALE.into());
        }
        let (saved, html) = version_at(db, &anchor.slot, Some(&replay.version_id))?;
        if &saved != replay {
            return Err(STALE.into());
        }
        html
    } else {
        source
    };
    let mut parts = Vec::new();
    for (allow, owner, label) in [
        (&grant.project, base, "本作要保留的内容，当次明确要求优先"),
        (&grant.personal, None, "跨作品的个人取舍，可完全不用"),
    ] {
        let Some(id) = allow else { continue };
        let note = load(db, owner)?;
        if !note.enabled || note.revision.as_ref() != Some(id) {
            return Err(STALE.into());
        }
        let quoted = serde_json::to_string(&note.text).map_err(|_| INVALID)?;
        parts.push(format!("{label} {quoted}"));
    }
    Ok(Materials {
        source,
        examples: parts.join("\n"),
    })
}

// Recheck inside the native send path. Preparing materials never dispatches
// requests or grants any additional tool, screenshot or conversation access.
pub(crate) fn verify(
    library: &Library,
    grant: Option<&Grant>,
    source: &str,
    examples: &str,
) -> Result<()> {
    let Some(grant) = grant else { return Ok(()) };
    let current = transaction(library, |db| prepare(db, grant))?;
    if current.source != source || current.examples != examples {
        return Err(STALE.into());
    }
    Ok(())
}

#[tauri::command]
pub async fn read_continuity(
    window: WebviewWindow,
    library: State<'_, Library>,
    slot: Option<String>,
) -> Result<Snapshot> {
    trusted(&window)?;
    transaction(&library, |db| snapshot(db, slot.as_deref()))
}

#[tauri::command]
pub async fn save_continuity(
    window: WebviewWindow,
    library: State<'_, Library>,
    change: Change,
) -> Result<Note> {
    trusted(&window)?;
    transaction(&library, |db| update(db, change))
}

#[tauri::command]
pub async fn prepare_continuity(
    window: WebviewWindow,
    library: State<'_, Library>,
    grant: Grant,
) -> Result<Materials> {
    trusted(&window)?;
    transaction(&library, |db| prepare(db, &grant))
}
