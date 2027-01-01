fn main() {
    println!("cargo:rerun-if-changed=icons/app.ico");
    println!("cargo:rerun-if-changed=icons/app.png");
    let manifest = tauri_build::AppManifest::new().commands(&[
        "local_art",
        "portal_startup",
        "library_usage",
        "backup_library",
        "restore_library",
        "read_image",
        "save_draft_brief",
        "read_library",
        "save_record",
        "save_components",
        "read_package",
        "preview_draft",
        "save_setting",
        "read_setting",
        "read_sync",
        "connect_sync",
        "cancel_sync_connection",
        "confirm_sync",
        "set_sync_enabled",
        "sync_online",
        "sync_library",
        "resolve_conflict",
        "generate_component",
        "create_artwork",
        "check_artwork",
        "read_continuity",
        "prepare_continuity",
        "save_continuity",
        "export_artwork",
        "vision_turn",
        "authorize_generation",
        "finish_generation",
        "vision_canvas",
        "detect_agent_tools",
        "save_model_key",
        "configure_native_agent",
        "test_native_agent_connection",
        "cancel_generation",
        "capture_studio",
        "export_package",
        "open_reference",
        "load_reference",
        "read_catalog",
        "load_catalog",
        "open_preview",
        "prepare_preview",
        "read_asset_details",
        "read_variant_snippet",
        "close_preview",
        "load_cover",
    ]);
    let attributes = tauri_build::Attributes::new().app_manifest(manifest);
    tauri_build::try_build(attributes).expect("failed to build the Tauri application");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        windows_version_strings();
    }
}

// Tauri puts numeric build metadata in the fourth Windows version field,
// but writes the original SemVer string in both Explorer labels.
fn windows_version_strings() {
    let version = env!("CARGO_PKG_VERSION");
    let Some((base, revision)) = version.split_once('+') else {
        return;
    };
    let revision: u16 = revision.parse().expect("invalid Windows build number");
    let file = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("resource.rc");
    let mut rc = std::fs::read_to_string(&file).expect("missing Tauri resource script");
    for key in ["FileVersion", "ProductVersion"] {
        let old = format!(r#"VALUE "{key}", "{version}""#);
        assert!(rc.contains(&old), "missing Tauri {key} resource");
        rc = rc.replace(&old, &format!(r#"VALUE "{key}", "{base}.{revision}""#));
    }
    std::fs::write(&file, rc).expect("cannot write Windows version labels");
    // Recompile the same resource. Tauri already emitted the linker directive.
    embed_resource::compile_for(file, std::iter::empty::<&str>(), embed_resource::NONE)
        .manifest_required()
        .expect("cannot compile Windows version labels");
}
