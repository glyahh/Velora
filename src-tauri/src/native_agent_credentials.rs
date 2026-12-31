use super::{endpoint, valid_model_name, validate_key, Result, MAX_MODEL_BYTES};
use crate::continuity::{save_personal, Note, PersonalEdit};
use crate::library::Library;
use reqwest::Url;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const SAVE_FAILED: &str = "无法保存本机配置";
const KEY_MISSING: &str = "请为当前地址重新填写密钥";

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum CredentialChange {
    Keep,
    Replace { key: String },
    Remove,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Language {
    Auto,
    Zh,
    En,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Detail {
    Auto,
    Brief,
    Long,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Configuration {
    endpoint: String,
    model: String,
    select_native: bool,
    credential: CredentialChange,
    preferences: bool,
    repair: bool,
    language: Language,
    detail: Detail,
    personal: PersonalEdit,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Configured {
    config: Value,
    cleanup_warning: Option<String>,
    personal: Note,
}

struct Service {
    legacy_target: String,
    setting: String,
}

impl Service {
    fn new(url: &Url) -> Self {
        let scope = format!("{:x}", Sha256::digest(url.as_str().as_bytes()));
        Self {
            legacy_target: format!("PersonalDesignStudio.Native.{scope}"),
            setting: format!("nativeCredential:{scope}"),
        }
    }

    fn target(&self, db: &Connection) -> Result<Option<String>> {
        let slot = setting(db, &self.setting)?;
        match slot.as_deref() {
            None => Ok(Some(self.legacy_target.clone())),
            Some("removed") => Ok(None),
            Some(slot) => Ok(Some(
                self.version(Uuid::parse_str(slot).map_err(|_| KEY_MISSING)?),
            )),
        }
    }

    fn version(&self, id: Uuid) -> String {
        format!("{}.{id}", self.legacy_target)
    }
}

fn setting(db: &Connection, key: &str) -> Result<Option<String>> {
    db.query_row("SELECT value FROM settings WHERE key=?1", [key], |row| {
        row.get(0)
    })
    .optional()
    .map_err(|_| SAVE_FAILED.into())
}

fn entry(target: &str) -> Result<keyring::Entry> {
    keyring::Entry::new_with_target(target, "PersonalDesignStudio", "studio")
        .map_err(|_| "无法访问系统凭据".into())
}

fn write_key(target: &str, key: Option<&str>) -> Result<()> {
    let entry = entry(target)?;
    if let Some(key) = key {
        return entry.set_password(key).map_err(|_| "无法保存密钥".into());
    }
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("无法从 Windows 凭据管理器移除原密钥".into()),
    }
}

pub(super) fn saved_key(library: &Library, url: &Url) -> Result<String> {
    let service = Service::new(url);
    library.with_db(|db| {
        Ok(service.target(db).and_then(|target| {
            entry(target.as_deref().ok_or(KEY_MISSING)?)?
                .get_password()
                .map_err(|_| KEY_MISSING.into())
        }))
    })?
}

pub(crate) fn configure(library: &Library, settings: Configuration) -> Result<Configured> {
    library.with_db(|db| Ok(save(db, settings, write_key)))?
}

fn save(
    db: &Connection,
    settings: Configuration,
    mut write_key: impl FnMut(&str, Option<&str>) -> Result<()>,
) -> Result<Configured> {
    let url = endpoint(&settings.endpoint)?;
    let model = settings.model.trim();
    if model.is_empty() || model.len() > MAX_MODEL_BYTES || !valid_model_name(model) {
        return Err("模型名称无效".into());
    }
    let replacement = match &settings.credential {
        CredentialChange::Replace { key } => {
            let key = validate_key(key)?;
            if key.is_empty() {
                return Err("请输入密钥".into());
            }
            Some((Uuid::new_v4(), key))
        }
        _ => None,
    };
    let remove = matches!(&settings.credential, CredentialChange::Remove);
    let changed = replacement.is_some() || remove;
    let service = Service::new(&url);
    let tx = db.unchecked_transaction().map_err(|_| SAVE_FAILED)?;
    let personal = save_personal(&tx, settings.personal)?;
    let old_target = service.target(&tx)?;
    let mut config = setting(&tx, "agent")?
        .and_then(|value| serde_json::from_str::<Value>(&value).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    let old = &config["native"];
    let same_address = old["endpoint"].as_str() == Some(url.as_str());
    let use_key = replacement.is_some()
        || (!remove && same_address && old_target.is_some() && old["useKey"] == true);
    let scope = old["scope"]
        .as_str()
        .filter(|scope| {
            !scope.is_empty()
                && same_address
                && !changed
                && old["preferences"] == settings.preferences
        })
        .map_or_else(|| Uuid::new_v4().to_string(), str::to_owned);
    config["native"] = json!({
        "endpoint": url.as_str(), "useKey": use_key, "scope": scope,
        "preferences": settings.preferences, "repair": settings.repair,
        "language": settings.language, "detail": settings.detail,
    });
    if !config["models"].is_object() {
        config["models"] = json!({});
    }
    config["models"]["native"] = json!(model);
    if settings.select_native || !config["provider"].is_string() {
        config["provider"] = json!("native");
    }
    let body = config.to_string();
    if body.len() > 8 * 1024 * 1024 {
        return Err("设置过长".into());
    }
    tx.execute(
        "INSERT OR REPLACE INTO settings VALUES ('agent',?1)",
        [body],
    )
    .map_err(|_| SAVE_FAILED)?;
    if changed {
        let slot = replacement.map_or_else(|| "removed".into(), |(id, _)| id.to_string());
        tx.execute(
            "INSERT OR REPLACE INTO settings VALUES (?1,?2)",
            params![service.setting, slot],
        )
        .map_err(|_| SAVE_FAILED)?;
    }

    // The current vault entry remains intact until SQLite commits the new selection.
    let pending = replacement.map(|(id, key)| (service.version(id), key));
    if let Some((target, key)) = &pending {
        write_key(target, Some(key))?;
    }
    if tx.commit().is_err() {
        if let Some((target, _)) = &pending {
            let _ = write_key(target, None);
        }
        return Err(SAVE_FAILED.into());
    }
    let cleanup_warning = old_target
        .filter(|_| changed)
        .and_then(|target| write_key(&target, None).err());
    Ok(Configured {
        config,
        cleanup_warning,
        personal,
    })
}
