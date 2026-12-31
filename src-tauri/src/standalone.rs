//! Export the exact, expanded preview. No model, library write, or caller-selected file path.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Write, path::Path};
use tauri::{Manager, WebviewWindow};

const INVALID: &str = "请选择完整、非空的单页 HTML";
const EXTERNAL: &str = "作品仍有未内联资源或不支持的跳转，请先处理依赖或导出素材包";
const STORAGE: &str = "无法写入下载目录，原件已保留";
const MAX_HTML: usize = 24 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportRequest {
    version_id: String,
    source_sha256: String,
    html: String,
    name: String,
    #[serde(default)]
    signature: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReceipt {
    version_id: String,
    source_sha256: String,
    sha256: String,
    bytes: usize,
    path: String,
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn inline(value: &str) -> bool {
    let value = value.trim();
    value.starts_with('#')
        || value
            .get(..5)
            .is_some_and(|s| s.eq_ignore_ascii_case("data:"))
}

fn check_css(css: &str) -> Result<(), String> {
    let lower = css.to_ascii_lowercase();
    if lower.contains("@import") {
        return Err(EXTERNAL.into());
    }
    // An embedded SVG can contain its own filter="url(%23id)".
    let mut rest = lower.as_str();
    while let Some((_, after)) = rest.split_once("url(") {
        let value = after.trim_start();
        let (start, end) = match value.as_bytes().first() {
            Some(b'"') => (&value[1..], '"'),
            Some(b'\'') => (&value[1..], '\''),
            _ => (value, ')'),
        };
        let (url, tail) = start.split_once(end).ok_or(EXTERNAL)?;
        if !inline(url) {
            return Err(EXTERNAL.into());
        }
        rest = tail;
    }
    Ok(())
}

// Structural preflight only. Dynamic behavior must still be checked during preview.
// Parse to inspect, but never reserialize the work or rewrite its CSS/JS.
pub(crate) fn validate_artwork(html: &str) -> Result<(), String> {
    if html.len() > MAX_HTML {
        return Err("单页超过 24 MB，请精简素材或导出整包".into());
    }
    let lower = html.trim_end().to_ascii_lowercase();
    if !lower.contains("<html") || !lower.ends_with("</html>") || html.contains('\0') {
        return Err(INVALID.into());
    }
    let doc = tauri_utils::html2::parse_doc(html.to_owned());
    let body = doc.body().ok_or(INVALID)?;
    if !body
        .children_it(false)
        .any(|n| n.is_element() || (n.is_text() && !n.text().trim().is_empty()))
    {
        return Err(INVALID.into());
    }
    let plates = doc.select("script[data-velora-plates]").exists();
    let tools = doc.select("script[data-v-art]").exists();
    for node in doc.root().descendants_it() {
        let Some(name) = node.node_name() else {
            continue;
        };
        let tag: &str = &name;
        if matches!(
            tag,
            "base" | "iframe" | "frame" | "frameset" | "object" | "embed"
        ) || (tag == "script" && node.has_attr("src"))
            || (tag == "meta"
                && node
                    .attr("http-equiv")
                    .is_some_and(|s| s.trim().eq_ignore_ascii_case("refresh")))
            || (tag == "img" && node.has_attr("data-velora") && !plates && !node.has_attr("src"))
        {
            return Err(EXTERNAL.into());
        }
        if tag == "style" {
            check_css(&node.text())?;
        }
        if tag == "script" && !tools && node.text().contains("VArt.") {
            return Err("请先内联作品使用的绘图工具".into());
        }
        for attr in node.attrs() {
            let key: &str = attr.name.local.as_ref();
            match key {
                "style" => check_css(&attr.value)?,
                "src" | "poster" | "href" | "background" if !inline(&attr.value) => {
                    return Err(EXTERNAL.into())
                }
                "srcset" | "action" | "formaction" | "ping" | "srcdoc" => {
                    return Err(EXTERNAL.into())
                }
                _ if key.starts_with("on") => return Err("请将内联事件移到 script 中".into()),
                _ => {}
            }
        }
    }
    Ok(())
}

fn escape(value: &str) -> String {
    // Encode CR as a reference so a CRLF source survives the outer HTML tokenizer.
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('\r', "&#13;")
}

fn page(html: &str, title: &str, signature: &str) -> String {
    let mark = if signature.is_empty() {
        String::new()
    } else {
        format!(r#"<bdi data-velora-signature>{}</bdi>"#, escape(signature))
    };
    // Keep the work in an opaque origin just like Studio preview. Its code cannot
    // access the parent, alter the signature or navigate the top-level document.
    format!(
        r#"<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src about:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'; worker-src 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>{title}</title>
<style>body{{margin:0}}iframe{{display:block;width:100%;height:100vh;height:100dvh;border:0}}bdi{{position:fixed;bottom:8px;right:12px;max-width:45vw;overflow-wrap:anywhere;background:#f7f6f2db;color:#171615;border-radius:4px;padding:2px 6px;font:12px/1.5 system-ui;pointer-events:none}}</style>
</head><body><iframe data-velora-artwork="1" title="{title}" sandbox="allow-scripts allow-downloads" referrerpolicy="no-referrer" srcdoc="{source}"></iframe>{mark}</body></html>"#,
        title = escape(title),
        source = escape(html)
    )
}

fn write_artwork(folder: &Path, request: ExportRequest) -> Result<ExportReceipt, String> {
    let ExportRequest {
        version_id,
        source_sha256,
        html,
        name,
        signature,
    } = request;
    if version_id.trim().is_empty()
        || version_id.len() > 256
        || digest(html.as_bytes()) != source_sha256
    {
        return Err("作品或版本已变化，请重新打开预览".into());
    }
    let name = name.trim();
    let signature = signature.trim();
    if name.is_empty()
        || name.chars().count() > 80
        || signature.chars().count() > 80
        || name.chars().chain(signature.chars()).any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
    {
        return Err("作品名和署名请各用不超过 80 个字符的单行文字".into());
    }
    validate_artwork(&html)?;
    let output = page(&html, name, signature);
    let sha256 = digest(output.as_bytes());
    let bytes = output.len();
    let label = name.replace(['<', '>', ':', '"', '/', '\\', '|', '?', '*'], "_");
    let stem = format!("Velora-{label}-{}", &sha256[..8]);
    let mut temp = tempfile::NamedTempFile::new_in(folder).map_err(|_| STORAGE)?;
    temp.write_all(output.as_bytes()).map_err(|_| STORAGE)?;
    temp.as_file().sync_all().map_err(|_| STORAGE)?;
    let mut dest = folder.join(format!("{stem}.html"));
    match temp.persist_noclobber(&dest) {
        Ok(_) => {}
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
            dest = folder.join(format!("{stem}-{}.html", uuid::Uuid::new_v4().simple()));
            e.file.persist_noclobber(&dest).map_err(|_| STORAGE)?;
        }
        Err(_) => return Err(STORAGE.into()),
    }
    Ok(ExportReceipt {
        version_id,
        source_sha256,
        sha256,
        bytes,
        path: dest.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn export_artwork(
    window: WebviewWindow,
    request: ExportRequest,
) -> Result<ExportReceipt, String> {
    crate::library::trusted(&window)?;
    let folder = window.path().download_dir().map_err(|_| "找不到下载目录")?;
    tauri::async_runtime::spawn_blocking(move || write_artwork(&folder, request))
        .await
        .map_err(|_| STORAGE)?
}
