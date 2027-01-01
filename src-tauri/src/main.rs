#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{Arc, Mutex};

use tauri::{webview::Color, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

mod asset_preview;
mod authoring;
mod catalog;
mod config;
mod continuity;
mod frontend_attestation;
mod library;
mod notion;
mod preview_manifest;
mod standalone;
mod sync;
mod vision_canvas;
mod windows_preview;

#[derive(Default)]
struct Studio {
    catalog: catalog::CatalogState,
    previews: Arc<asset_preview::PreviewServer>,
    portal_progress: Mutex<PortalProgress>,
}

#[tauri::command]
fn local_art(window: WebviewWindow, name: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use sha2::{Digest, Sha256};
    if !is_gallery(&window) {
        return Err("仅工作室可读".into());
    }
    let hash = match name.as_str() {
        "passage-1.jpg" => "476fb6b92fae31323ca3fb6e954d563dca5e975d64be3493a399fa254a3820dc",
        "silk-1.jpg" => "9b1abf14ef21117dea3846637003e03c771be57eefaea0b8aef892be7af1f952",
        "ice-1.jpg" => "1a56e498e38ed0f014857d6954d770030da23ed7fcec968adfe6db0d923784fa",
        "9.jpg" => "a66c6cf23928be999d42cec0c87f957fdbeb9f584a332f7dc182c17cd5820fda",
        "7.jpg" => "aad7266b240a819dfd79d09b5b245fcec70c59b4bd55bb52ed07453cf5b90248",
        "16.jpg" => "015dbe160e5322a496be222c1ef53e71834b8bea50cb84df73206b3abe7df37d",
        "0.mp3" => "c9f9be5110a34bbb13007a07973c2d1b0bf329007d0a15c1df0d89fe4e99a4f8",
        "1.mp3" => "2cd44e9e637bed4d66170c442187c1021f238264605e4888f0a2ea544fc4e1d2",
        "2.mp3" => "1a0b462d73eca8d9de3dfd306e1b837d7a3cd6c0d67428c6efa504da8ef6bc90",
        "ocean.jpg" => "fd033f0bb5a33ec3b2be0fb2569015880b1528c1f5a790f6b0e33aa5a6df4966",
        "sky.jpg" => "29a418a254adea5b74ddab6864ce3e766c972608bac0b66bb36b90f922b5ecbb",
        "landers-peak.webp" => "10089e7d98fb94681152209161e3af245ce90e592b82622f9392841e54d52325",
        "agent-board.jpg" => "4464cdcaa7abbee411a95eaabf7bb9b8654ec240982a8eedae56673fa1c5540e",
        _ => return Err("未知素材".into()),
    };
    let path = window
        .path()
        .app_local_data_dir()
        .map_err(|_| "本机资料不可用")?
        .join("local-art-05")
        .join(&name);
    let raw = std::fs::read(path).map_err(|_| "找不到本机素材")?;
    if format!("{:x}", Sha256::digest(&raw)) != hash {
        return Err("本机素材已变化".into());
    }
    let mime = if name.ends_with(".webp") {
        "image/webp"
    } else if name.ends_with(".mp3") {
        "audio/mpeg"
    } else {
        "image/jpeg"
    };
    Ok(format!("data:{mime};base64,{}", STANDARD.encode(raw)))
}

fn is_gallery(window: &WebviewWindow) -> bool {
    window.label() == "main" && window.url().is_ok_and(|url| windows_preview::app_url(&url))
}

#[derive(Default, PartialEq, Eq)]
enum PortalProgress {
    #[default]
    Waiting,
    Warming,
    Presented,
    Failed,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum PortalStartup {
    Loading,
    Animated,
    RouteReady,
    ReducedMotion,
    GpuUnavailable,
    Failed,
}

#[cfg(target_os = "windows")]
fn show_portal_error(window: &WebviewWindow) {
    use windows::{
        core::w,
        Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK},
    };

    unsafe {
        MessageBoxW(
            window.hwnd().ok(),
            w!("欢迎页未能启动，请关闭后重新打开 Velora。"),
            w!("Velora"),
            MB_OK | MB_ICONERROR,
        );
    }
    window.app_handle().exit(1);
}

#[tauri::command]
fn portal_startup(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    phase: PortalStartup,
) -> Result<(), String> {
    if !is_gallery(&window) {
        return Err("Untrusted startup window".into());
    }
    let mut progress = studio
        .portal_progress
        .lock()
        .map_err(|error| error.to_string())?;
    if matches!(
        *progress,
        PortalProgress::Presented | PortalProgress::Failed
    ) {
        return Ok(());
    }
    match phase {
        PortalStartup::Loading => {
            *progress = PortalProgress::Warming;
            return Ok(());
        }
        PortalStartup::Animated
        | PortalStartup::RouteReady
        | PortalStartup::ReducedMotion
        | PortalStartup::GpuUnavailable => {
            if window.show().is_ok() {
                *progress = PortalProgress::Presented;
                return Ok(());
            }
        }
        PortalStartup::Failed => {}
    }
    *progress = PortalProgress::Failed;
    drop(progress);
    let failed = window.clone();
    window
        .run_on_main_thread(move || show_portal_error(&failed))
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn read_catalog(
    window: WebviewWindow,
    studio: State<'_, Studio>,
) -> Result<Option<catalog::CatalogSnapshot>, notion::CatalogError> {
    if !is_gallery(&window) {
        return Err(notion::CatalogError::UntrustedWindow);
    }
    studio.catalog.read()
}

#[tauri::command]
async fn load_catalog(
    window: WebviewWindow,
    studio: State<'_, Studio>,
) -> Result<catalog::CatalogSnapshot, notion::CatalogError> {
    if !is_gallery(&window) {
        return Err(notion::CatalogError::UntrustedWindow);
    }
    studio.catalog.refresh().await
}

#[tauri::command]
async fn open_preview(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    id: String,
    version_key: String,
    variant_id: Option<String>,
    warmed_only: Option<bool>,
    retain: Option<String>,
) -> Result<asset_preview::PreviewTicket, asset_preview::PreviewError> {
    let grant = preview_grant(&window, &studio, &id, &version_key)?;
    if let Some(session) = retain.as_deref() {
        return studio
            .previews
            .open_retaining(grant, variant_id.as_deref(), false, Some(session))
            .await;
    }
    studio
        .previews
        .open(grant, variant_id.as_deref(), warmed_only.unwrap_or(false))
        .await
}

#[tauri::command]
async fn prepare_preview(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    id: String,
    version_key: String,
) -> Result<asset_preview::PrepareStatus, asset_preview::PreviewError> {
    let grant = preview_grant(&window, &studio, &id, &version_key)?;
    studio.previews.prepare(grant).await
}

fn preview_grant(
    window: &WebviewWindow,
    studio: &Studio,
    id: &str,
    version_key: &str,
) -> Result<catalog::AuthorizedAsset, asset_preview::PreviewError> {
    if !is_gallery(window) {
        return Err(asset_preview::PreviewError::AccessDenied);
    }
    if let Some(grant) = window.state::<library::Library>().grant(id, version_key) {
        return Ok(grant);
    }
    studio
        .catalog
        .authorize(id, Some(version_key))
        .ok_or(asset_preview::PreviewError::MissingVersion)
}

#[tauri::command]
async fn read_asset_details(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    id: String,
    version_key: String,
) -> Result<Vec<asset_preview::VariantSummary>, asset_preview::PreviewError> {
    let grant = preview_grant(&window, &studio, &id, &version_key)?;
    studio.previews.describe(grant).await
}

#[tauri::command]
async fn read_variant_snippet(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    id: String,
    version_key: String,
    variant_id: String,
) -> Result<String, asset_preview::PreviewError> {
    let grant = preview_grant(&window, &studio, &id, &version_key)?;
    studio
        .previews
        .read_variant_snippet(grant, &variant_id)
        .await
}

#[tauri::command]
fn close_preview(window: WebviewWindow, studio: State<'_, Studio>, session: String) {
    if is_gallery(&window) {
        studio.previews.close(&session);
    }
}

#[tauri::command]
async fn load_cover(
    window: WebviewWindow,
    studio: State<'_, Studio>,
    id: String,
    version_key: String,
) -> Result<String, asset_preview::PreviewError> {
    let grant = preview_grant(&window, &studio, &id, &version_key)?;
    studio.previews.load_cover(grant).await
}

#[cfg(target_os = "windows")]
fn apply_windows_transparent_border(window: &WebviewWindow) {
    use windows::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        UI::{
            Shell::{DefSubclassProc, SetWindowSubclass},
            WindowsAndMessaging::{
                IsZoomed, SetWindowPos, NCCALCSIZE_PARAMS, SWP_FRAMECHANGED, SWP_NOACTIVATE,
                SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WM_NCCALCSIZE,
            },
        },
    };

    // Tao reserves a thin non-client strip for the Windows 11 shadow.
    // Extend only the restored window's content to the top, keeping resize borders.
    unsafe extern "system" fn extend_top(
        hwnd: HWND,
        msg: u32,
        wp: WPARAM,
        lp: LPARAM,
        _: usize,
        _: usize,
    ) -> LRESULT {
        if msg != WM_NCCALCSIZE || wp.0 == 0 || IsZoomed(hwnd).as_bool() {
            return DefSubclassProc(hwnd, msg, wp, lp);
        }
        // WM_NCCALCSIZE with nonzero wParam supplies a writable NCCALCSIZE_PARAMS.
        let params = lp.0 as *mut NCCALCSIZE_PARAMS;
        let top = (*params).rgrc[0].top;
        let result = DefSubclassProc(hwnd, msg, wp, lp);
        (*params).rgrc[0].top = top;
        result
    }

    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWCP_ROUND: u32 = 2;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut std::ffi::c_void,
            dw_attribute: u32,
            pv_attribute: *const std::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                (&DWMWCP_ROUND as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            if SetWindowSubclass(hwnd, Some(extend_top), 1, 0).as_bool() {
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    0,
                    0,
                    0,
                    0,
                    SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
            let _ = DwmSetWindowAttribute(
                hwnd.0,
                DWMWA_BORDER_COLOR,
                (&DWMWA_COLOR_NONE as *const u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

fn main() -> tauri::Result<()> {
    let context = tauri::generate_context!();
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--verify-frontend-assets")) {
        let result = match (args.next(), args.next()) {
            (Some(directory), None) => frontend_attestation::verify(&context, directory.as_ref()),
            _ => Err("Expected one verified frontend directory".into()),
        };
        match result {
            Ok(files) => println!(
                "{}",
                serde_json::json!({
                    "check": frontend_attestation::CHECK,
                    "files": files,
                })
            ),
            Err(error) => {
                eprintln!("Embedded frontend verification failed: {error}");
                std::process::exit(1);
            }
        }
        return Ok(());
    }
    tauri::Builder::default()
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(done) = window.state::<authoring::Jobs>().stop_for_exit() {
                    api.prevent_close();
                    let window = window.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = done.await;
                        let _ = window.close();
                    });
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            library::backup::library_usage,
            library::backup::backup_library,
            library::backup::restore_library,
            library::read_image,
            library::save_draft_brief,
            library::read_library,
            library::save_record,
            library::save_components,
            library::read_package,
            library::preview_draft,
            library::save_setting,
            library::read_setting,
            sync::sync_library,
            sync::resolve_conflict,
            local_art,
            portal_startup,
            sync::read_sync,
            sync::cancel_sync_connection,
            sync::connect_sync,
            sync::confirm_sync,
            sync::set_sync_enabled,
            sync::sync_online,
            authoring::generate_component,
            authoring::creation::create_artwork,
            authoring::creation::check_artwork,
            continuity::read_continuity,
            continuity::prepare_continuity,
            continuity::save_continuity,
            standalone::export_artwork,
            authoring::vision_turn,
            authoring::review_session::authorize_generation,
            authoring::review_session::finish_generation,
            vision_canvas::vision_canvas,
            authoring::detect_agent_tools,
            authoring::save_model_key,
            authoring::configure_native_agent,
            authoring::test_native_agent_connection,
            authoring::cancel_generation,
            library::capture_studio,
            library::export_package,
            authoring::open_reference,
            authoring::load_reference,
            read_catalog,
            load_catalog,
            open_preview,
            prepare_preview,
            read_asset_details,
            read_variant_snippet,
            close_preview,
            load_cover
        ])
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                // A second launch may focus or restore an already presented window.
                if app
                    .state::<Studio>()
                    .portal_progress
                    .lock()
                    .is_ok_and(|progress| *progress == PortalProgress::Presented)
                {
                    let _ = window.unminimize();
                    let _ = window.set_focus();
                }
            }
        }))
        .setup(|app| {
            let data_dir = app.path().app_local_data_dir()?;
            app.manage(library::Library::open(data_dir).map_err(std::io::Error::other)?);
            app.manage(authoring::Jobs::default());
            app.manage(Studio {
                catalog: catalog::CatalogState::new(app.path().app_local_data_dir().ok()),
                ..Studio::default()
            });
            let executable = std::env::current_exe()?;
            let install_directory = executable.parent().ok_or("missing application directory")?;
            let webview_data = install_directory.join("WebView2");

            let window =
                WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                    .disable_drag_drop_handler()
                    .title("Velora")
                    .inner_size(1380.0, 860.0)
                    .min_inner_size(920.0, 580.0)
                    .decorations(false)
                    .shadow(true)
                    .center()
                    .visible(false)
                    .background_color(Color(247, 246, 242, 255))
                    .data_directory(webview_data)
                    .incognito(true)
                    .devtools(false)
                    .on_navigation(windows_preview::app_url)
                    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                    .build()?;
            #[cfg(target_os = "windows")]
            apply_windows_transparent_border(&window);
            sync::start(window.clone());
            let previews = Arc::clone(&app.state::<Studio>().previews);
            window.with_webview(move |webview| {
                let _ = windows_preview::install(webview, previews);
            })?;
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                let failed = window.clone();
                let _ = window.run_on_main_thread(move || {
                    let studio = failed.state::<Studio>();
                    let expired = studio.portal_progress.lock().is_ok_and(|mut progress| {
                        if !matches!(*progress, PortalProgress::Waiting | PortalProgress::Warming) {
                            return false;
                        }
                        *progress = PortalProgress::Failed;
                        true
                    });
                    // Terminate a stuck boot explicitly; never unveil the loading surface.
                    if expired {
                        show_portal_error(&failed);
                    }
                });
            });
            Ok(())
        })
        .run(context)
}
