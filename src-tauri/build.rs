fn main() {
    println!("cargo:rerun-if-changed=icons/app.ico");
    println!("cargo:rerun-if-changed=icons/app.png");
    let manifest = tauri_build::AppManifest::new().commands(&[
        "library_usage",
        "backup_library",
        "restore_library",
        "read_image",
        "save_draft_brief",
        "read_library",
        "save_record",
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
        "detect_agent_tools",
        "save_model_key",
        "configure_native_agent",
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
}
