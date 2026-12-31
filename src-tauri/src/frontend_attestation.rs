use std::{error::Error, fs, path::Path};

use tauri_utils::{assets::AssetKey, html2};

pub const CHECK: &str = "velora-embedded-frontend-v1";

pub fn verify(context: &tauri::Context<tauri::Wry>, root: &Path) -> Result<usize, Box<dyn Error>> {
    if !root.join("index.html").is_file() {
        return Err("Expected a frontend directory containing index.html".into());
    }
    let count = verify_directory(context, root, root)?;
    if count != context.assets().iter().count() {
        return Err("The embedded frontend has a different file count".into());
    }
    Ok(count)
}

fn verify_directory(
    context: &tauri::Context<tauri::Wry>,
    root: &Path,
    directory: &Path,
) -> Result<usize, Box<dyn Error>> {
    let mut count = 0;
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        let path = entry.path();
        let kind = entry.file_type()?;
        if kind.is_dir() {
            count += verify_directory(context, root, &path)?;
            continue;
        }
        if !kind.is_file() {
            return Err(format!("Unexpected frontend file type: {}", path.display()).into());
        }
        let name = path.strip_prefix(root)?;
        let actual = context
            .assets()
            .get(&AssetKey::from(name))
            .ok_or_else(|| format!("Missing embedded frontend file: {}", name.display()))?;
        let mut expected = fs::read(&path)?;
        let security = &context.config().app.security;
        if path
            .extension()
            .is_some_and(|extension| extension == "html")
            && security.csp.is_some()
        {
            // Tauri parses HTML and adds CSP nonce placeholders before embedding.
            let document = html2::parse_doc(String::from_utf8_lossy(&expected).into_owned());
            html2::inject_nonce_token(
                &document,
                &security.dangerous_disable_asset_csp_modification,
            );
            expected = html2::serialize_doc(&document);
        }
        if actual.as_ref() != expected {
            return Err(format!("Embedded frontend file differs: {}", name.display()).into());
        }
        count += 1;
    }
    Ok(count)
}
