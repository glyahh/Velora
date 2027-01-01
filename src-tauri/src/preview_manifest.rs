use std::collections::HashSet;

use serde::{Deserialize, Serialize};

pub const MAX_PREVIEW_BYTES: usize = 128 * 1024 * 1024;
const MAX_VARIANT_SNIPPET_BYTES: usize = 256 * 1024;

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct PreviewManifest {
    pub version: u8,
    pub entry: String,
    #[serde(default)]
    pub cover: Option<String>,
    pub files: Vec<PreviewFile>,
    #[serde(default)]
    pub variants: Vec<PreviewVariant>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct PreviewFile {
    pub path: String,
    pub bytes: usize,
    pub sha256: String,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
pub struct PreviewVariant {
    #[serde(flatten)]
    pub summary: VariantSummary,
    pub entry: String,
    pub snippet: PreviewFile,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct VariantSummary {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
}

impl PreviewManifest {
    pub fn variant(&self, id: &str) -> Option<&PreviewVariant> {
        self.variants
            .iter()
            .find(|variant| variant.summary.id == id)
    }
}

impl PreviewFile {
    fn has_valid_integrity(&self) -> bool {
        self.sha256.len() == 64 && self.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())
    }
}

pub fn decode(body: &[u8]) -> Result<PreviewManifest, serde_json::Error> {
    let manifest: PreviewManifest = serde_json::from_slice(body)?;
    if manifest.version != 1 || !manifest.entry.ends_with(".html") {
        return Err(serde::de::Error::custom("invalid preview entry"));
    }

    let mut seen = HashSet::new();
    let mut bytes = 0usize;
    for file in &manifest.files {
        let allows_empty_content = matches!(
            file.path.rsplit_once('.').map(|(_, extension)| extension),
            Some("css" | "js" | "mjs")
        );
        if !file.has_valid_integrity()
            || (file.bytes == 0 && !allows_empty_content)
            || !file
                .path
                .strip_prefix("preview/")
                .is_some_and(valid_preview_path)
            || !seen.insert(file.path.as_str())
        {
            return Err(serde::de::Error::custom("invalid preview resource"));
        }
        bytes = bytes
            .checked_add(file.bytes)
            .filter(|sum| *sum <= MAX_PREVIEW_BYTES)
            .ok_or_else(|| serde::de::Error::custom("preview exceeds memory budget"))?;
    }
    if let Some(cover) = &manifest.cover {
        let relative = cover.strip_prefix("preview/").unwrap_or(cover);
        if !valid_preview_path(relative) {
            return Err(serde::de::Error::custom("invalid preview cover"));
        }
    }
    if !seen.contains(manifest.entry.as_str()) {
        return Err(serde::de::Error::custom("preview entry is missing"));
    }

    let mut variant_ids = HashSet::new();
    let mut variant_entries = HashSet::new();
    for variant in &manifest.variants {
        let id = variant.summary.id.as_str();
        if !variant_id_is_valid(id)
            || !variant_ids.insert(id)
            || variant.summary.label.trim().is_empty()
            || !variant.entry.ends_with(".html")
            || !seen.contains(variant.entry.as_str())
            || !variant_entries.insert(variant.entry.as_str())
            || variant.snippet.path != format!("src/variants/{id}.html")
            || !variant.snippet.has_valid_integrity()
            || !(1..=MAX_VARIANT_SNIPPET_BYTES).contains(&variant.snippet.bytes)
        {
            return Err(serde::de::Error::custom("invalid preview variant"));
        }
    }
    Ok(manifest)
}

fn variant_id_is_valid(id: &str) -> bool {
    (1..=80).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn valid_preview_path(relative: &str) -> bool {
    valid_path(relative, 240)
}

pub fn valid_member(path: &str) -> bool {
    valid_path(path, 255)
}

// Package members are virtual keys, never extracted as Windows filenames.
fn valid_path(path: &str, max_bytes: usize) -> bool {
    path.len() <= max_bytes
        && path.split('/').all(|segment| {
            !segment.is_empty()
                && !segment.starts_with('.')
                && segment.chars().all(|c| {
                    c.is_ascii_alphanumeric()
                        || matches!(c, '-' | '_' | '.' | '\u{3400}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{20000}'..='\u{2fa1f}' | '\u{30000}'..='\u{3347f}')
                })
        })
}
