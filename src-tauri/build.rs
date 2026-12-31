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
    // Cargo uses SemVer metadata. Windows displays the patch train as a fourth field.
    if let Some((version, revision)) = env!("CARGO_PKG_VERSION").split_once('+') {
        if revision.parse::<u16>().is_ok() {
            std::env::set_var("CARGO_PKG_VERSION", format!("{version}.{revision}"));
        }
    }
    tauri_build::try_build(attributes).expect("failed to build the Tauri application");
}
