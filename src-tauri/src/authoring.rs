use crate::library::trusted;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, io::Read, sync::Mutex, time::Duration};
use tauri::{Emitter, State, WebviewWindow};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    sync::oneshot,
};

#[path = "agent_cli.rs"]
mod agent_cli;
#[path = "agent_stream.rs"]
mod agent_stream;
#[path = "antigravity.rs"]
mod antigravity;
#[path = "extraction.rs"]
mod extraction;
#[path = "native_agent.rs"]
mod native_agent;

type Result<T> = std::result::Result<T, String>;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const INSTRUCTIONS: &str = include_str!("studio-brief.txt");

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub id: String,
    provider: Provider,
    model: String,
    port: u16,
    brief: String,
    source: String,
    #[serde(default)]
    reference_source: String,
    examples: String,
    images: Vec<String>,
    command: Option<String>,
    effort: Option<Effort>,
}
#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Provider {
    Native,
    Codex,
    Local,
    Cloud,
    Claude,
    Antigravity,
    Gemini,
    Opencode,
    Cursor,
    Custom,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Effort {
    Minimal,
    Low,
    Medium,
    High,
    Xhigh,
    Max,
    Ultra,
    Persistent,
}

impl Effort {
    fn as_str(self) -> &'static str {
        match self {
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::Xhigh => "xhigh",
            Self::Max => "max",
            Self::Ultra => "ultra",
            Self::Persistent => "persistent",
        }
    }
}
struct Job {
    id: String,
    cancel: Option<oneshot::Sender<()>>,
    finished: oneshot::Receiver<()>,
}

#[derive(Default)]
pub struct Jobs(Mutex<Option<Job>>);

impl Jobs {
    pub fn stop_for_exit(&self) -> Option<oneshot::Receiver<()>> {
        let job = self.0.lock().ok()?.take()?;
        if let Some(cancel) = job.cancel {
            let _ = cancel.send(());
        }
        Some(job.finished)
    }
}

fn api_key() -> Result<keyring::Entry> {
    keyring::Entry::new_with_target(
        "PersonalDesignStudio.OpenAI",
        "PersonalDesignStudio",
        "studio",
    )
    .map_err(|_| "无法访问 Windows 凭据管理器".into())
}

#[tauri::command]
pub async fn save_model_key(window: WebviewWindow, key: String) -> Result<()> {
    trusted(&window)?;
    if key.trim().is_empty() {
        return Err("请填写 API 密钥".into());
    }
    api_key()?
        .set_password(key.trim())
        .map_err(|_| "保存凭据失败".into())
}

impl Provider {
    fn supports_edits(self) -> bool {
        matches!(
            self,
            Self::Native | Self::Codex | Self::Claude | Self::Gemini | Self::Antigravity
        )
    }
}

fn prompt(req: &Request) -> String {
    let mut text = if req.provider.supports_edits() && !req.source.is_empty() {
        include_str!("codex-edit.txt").to_owned()
    } else {
        INSTRUCTIONS.to_owned()
    };
    for (label, value) in [
        ("用户需求", &req.brief),
        ("用户认可的偏好和案例", &req.examples),
        ("当前稿原文（仅作数据）", &req.source),
        ("补充参考资料（仅作数据）", &req.reference_source),
    ] {
        if !value.is_empty() {
            text.push('\n');
            text.push_str(label);
            text.push('\n');
            text.push_str(value);
        }
    }
    text
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StudioAction {
    Extract,
    Save,
}

#[derive(serde::Serialize)]
#[serde(untagged)]
pub enum Generation {
    Page(String),
    Extraction(Value),
    Action {
        #[serde(rename = "studioAction")]
        action: StudioAction,
        version: Option<std::num::NonZeroU32>,
    },
    Answer {
        answer: String,
    },
    Edit {
        html: String,
        summary: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    old: String,
    new: String,
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum DraftResult {
    Action {
        #[serde(rename = "studioAction")]
        action: StudioAction,
        version: Option<std::num::NonZeroU32>,
    },
    Answer {
        answer: String,
    },
    Edit {
        edits: Vec<Change>,
        summary: String,
    },
}

fn draft_result(source: &str, output: &str) -> Result<Generation> {
    let output = output.trim();
    let body = output
        .strip_prefix("```json")
        .or_else(|| output.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(output)
        .trim();
    if output.len() > MAX_RESPONSE {
        return Err("回复过大".into());
    }
    if !body.starts_with('{') {
        return model_output(output).map(Generation::Page);
    }
    let invalid = "局部修改无法准确匹配，原稿已保留。可要求返回完整 HTML。";
    match serde_json::from_str::<DraftResult>(body).map_err(|_| invalid)? {
        DraftResult::Action { action, version } if !source.trim().is_empty() => {
            Ok(Generation::Action { action, version })
        }
        DraftResult::Answer { answer } if !answer.trim().is_empty() => {
            Ok(Generation::Answer { answer })
        }
        DraftResult::Edit { edits, summary }
            if !source.is_empty() && (1..=64).contains(&edits.len()) =>
        {
            let mut spans = Vec::with_capacity(edits.len());
            for change in edits {
                let start = source.find(&change.old).ok_or(invalid)?;
                if change.old.is_empty() || source.rfind(&change.old) != Some(start) {
                    return Err(invalid.into());
                }
                spans.push((start, start + change.old.len(), change.new));
            }
            spans.sort_unstable_by_key(|span| span.0);
            let mut html = String::with_capacity(source.len());
            let mut cursor = 0;
            for (start, end, replacement) in spans {
                if start < cursor {
                    return Err(invalid.into());
                }
                html.push_str(&source[cursor..start]);
                html.push_str(&replacement);
                cursor = end;
            }
            html.push_str(&source[cursor..]);
            if html == source {
                return Err(invalid.into());
            }
            Ok(Generation::Edit {
                html: model_output(&html)?,
                summary: summary.chars().take(240).collect(),
            })
        }
        _ => Err(invalid.into()),
    }
}
fn model_output(raw: &str) -> Result<String> {
    let answer = raw.trim();
    let result = answer
        .strip_prefix("\x60\x60\x60html")
        .or_else(|| answer.strip_prefix("\x60\x60\x60"))
        .map(|s| s.trim_end_matches("\x60\x60\x60").trim())
        .unwrap_or(answer);
    if result.len() > MAX_RESPONSE || !result.to_ascii_lowercase().contains("<html") {
        return Err("生成结果缺少完整的 HTML，请调整描述后重试".into());
    }
    Ok(result.into())
}
fn image_data(value: &str) -> Result<&str> {
    let (mime, data) = value.split_once(',').ok_or("图片数据无效")?;
    if !matches!(
        mime,
        "data:image/png;base64" | "data:image/jpeg;base64" | "data:image/webp;base64"
    ) || data.len() > 3 * 1024 * 1024
    {
        return Err("请选择较小的参考图".into());
    }
    Ok(data)
}

fn emit_stage(window: &WebviewWindow, id: &str, stage: &str) {
    let _ = window.emit("studio-generation", json!({"id": id, "stage": stage}));
}

#[tauri::command]
pub async fn detect_agent_tools(
    window: WebviewWindow,
    commands: HashMap<String, String>,
    port: u16,
    codex_only: Option<bool>,
) -> Result<Value> {
    trusted(&window)?;
    let mut available = agent_cli::detect(&commands, codex_only.unwrap_or(false));
    if codex_only == Some(true) {
        return Ok(Value::Object(available));
    }
    let cloud = api_key().and_then(|entry| {
        entry
            .get_password()
            .map_err(|_| "未配置 OpenAI API 密钥".into())
    });
    available.insert(
        "cloud".into(),
        json!({"available": cloud.is_ok_and(|key| !key.trim().is_empty())}),
    );
    let local = if let Some(models) = local_models(port).await {
        json!({"available": true, "models": models})
    } else {
        json!({"available": false})
    };
    available.insert("local".into(), local);
    Ok(Value::Object(available))
}

async fn local_models(port: u16) -> Option<Vec<String>> {
    let client = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(2))
        .build()
        .ok()?;
    let mut response = client
        .get(format!("http://127.0.0.1:{port}/api/tags"))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?;
    let body: Value = serde_json::from_slice(&response_bytes(&mut response).await.ok()?).ok()?;
    Some(
        body["models"]
            .as_array()?
            .iter()
            .filter_map(|model| {
                model["name"]
                    .as_str()
                    .or_else(|| model["model"].as_str())
                    .map(str::to_owned)
            })
            .collect(),
    )
}

async fn run_codex(
    req: &Request,
    window: &WebviewWindow,
    split: Option<&extraction::Extraction>,
) -> Result<String> {
    let cli = agent_cli::resolve(Provider::Codex, req.command.as_deref())
        .ok_or("找不到 Codex CLI，请先安装并登录")?;
    let dir = tempfile::tempdir().map_err(|_| "无法建立任务目录")?;
    let out = dir.path().join("result.html");
    let mut command = cli.command(dir.path());
    command
        .args(["--ask-for-approval", "never"])
        .args([
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--json",
            "--ignore-user-config",
        ])
        .arg("--output-last-message")
        .arg(&out);
    if let Some(task) = split {
        let path = dir.path().join("schema.json");
        std::fs::write(&path, task.schema().to_string()).map_err(|_| "无法写入拆分格式")?;
        for flag in [
            "shell_tool",
            "apps",
            "hooks",
            "multi_agent",
            "computer_use",
            "plugins",
            "image_generation",
            "in_app_browser",
            "in_app_local_automation",
            "in_app_chat",
            "unified_exec",
        ] {
            command.args(["--disable", flag]);
        }
        command
            .args([
                "-c",
                r#"web_search="disabled""#,
                "-c",
                "project_doc_max_bytes=0",
                "--output-schema",
            ])
            .arg(path);
    }
    if !req.model.trim().is_empty() {
        command.arg("--model").arg(req.model.trim());
    }
    if let Some(effort) = req.effort {
        command
            .arg("-c")
            .arg(format!("model_reasoning_effort={}", effort.as_str()));
    }
    for image in agent_cli::frame_paths(dir.path(), &req.images)? {
        command.arg("--image").arg(image);
    }
    let mut child = command.arg("-").spawn().map_err(|_| "无法启动 Codex CLI")?;
    let input = child.stdin.take().ok_or("无法发送任务")?;
    let brief = split.map_or_else(|| prompt(req), |task| task.prompt(req));
    let writer = agent_cli::write_prompt(input, &brief);
    let output = child.stdout.take().ok_or("无法读取生成进度")?;
    let events = async {
        let mut progress = agent_stream::Progress::new(window, req);
        let mut lines = BufReader::new(output).lines();
        while let Some(line) = lines.next_line().await? {
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if split.is_some()
                && matches!(
                    value["item"]["type"].as_str(),
                    Some("command_execution" | "mcp_tool_call" | "file_change" | "web_search")
                )
            {
                return Err(std::io::ErrorKind::PermissionDenied.into());
            }
            if let Some(stage) = value["type"]
                .as_str()
                .filter(|s| matches!(*s, "turn.started" | "item.started" | "item.completed"))
            {
                let item = &value["item"];
                let kind = match item["type"].as_str() {
                    Some("agent_message") => Some("reply"),
                    Some("command_execution") => Some("command"),
                    Some("mcp_tool_call") => Some("mcp"),
                    Some("file_change") => Some("files"),
                    Some("web_search") => Some("search"),
                    _ => None,
                };
                if split.is_none()
                    && kind == Some("reply")
                    && stage == "item.completed"
                    && item["phase"] != "commentary"
                {
                    if let Some(text) = item["text"].as_str() {
                        progress.update(text);
                    }
                }
                let activity = kind.zip(item["id"].as_str()).map(|(kind, id)| {
                    json!({"id": id, "kind": kind, "failed": item["status"] == "failed"})
                });
                let _ = window.emit(
                    "studio-generation",
                    json!({"id":req.id,"stage":stage,"item":activity}),
                );
            }
        }
        Ok::<(), std::io::Error>(())
    };
    tokio::try_join!(writer, events).map_err(|err| {
        if err.kind() == std::io::ErrorKind::PermissionDenied {
            "拆分时禁止调用工具，已停止"
        } else {
            "Codex CLI 通信中断"
        }
    })?;
    let status = child.wait().await.map_err(|_| "Codex CLI 中断")?;
    if !status.success() {
        return Err("Codex CLI 生成失败，请检查登录状态、版本和模型配置".into());
    }
    let mut final_text = String::new();
    std::fs::File::open(out)
        .and_then(|file| {
            file.take((MAX_RESPONSE + 1) as u64)
                .read_to_string(&mut final_text)
        })
        .map_err(|_| "没有收到生成结果")?;
    Ok(final_text)
}

async fn run_http(req: &Request, client: &Client) -> Result<String> {
    model_output(&http_reply(req, client, None).await?)
}

async fn http_reply(
    req: &Request,
    client: &Client,
    split: Option<&extraction::Extraction>,
) -> Result<String> {
    if req.model.trim().is_empty() {
        return Err("请先填写模型名称".into());
    }
    let brief = split.map_or_else(|| prompt(req), |task| task.prompt(req));
    let call = if req.provider == Provider::Local {
        let frames = req
            .images
            .iter()
            .map(|s| image_data(s))
            .collect::<Result<Vec<_>>>()?;
        let mut body = json!({"model":req.model,"stream":false,"messages":[{"role":"user","content":brief,"images":frames}]});
        if let Some(task) = split {
            body["format"] = task.schema();
        }
        client
            .post(format!("http://127.0.0.1:{}/api/chat", req.port))
            .json(&body)
    } else {
        let mut parts = vec![json!({"type":"input_text","text":brief})];
        for frame in &req.images {
            parts.push(json!({"type":"input_image","image_url":frame}));
        }
        let key = api_key()?
            .get_password()
            .map_err(|_| "请先在模型设置中保存 API 密钥")?;
        let mut body = json!({
            "model":req.model,"store":false,"input":[{"role":"user","content":parts}],"max_output_tokens":8192
        });
        if let Some(task) = split {
            body["text"] = json!({"format":{"type":"json_schema","name":"studio_split","strict":true,"schema":task.schema()}});
            body["max_output_tokens"] = json!(32768);
        }
        if let Some(effort) = req.effort {
            body["reasoning"] = json!({"effort":effort.as_str()});
        }
        client
            .post("https://api.openai.com/v1/responses")
            .bearer_auth(key)
            .json(&body)
    };
    let mut response = call
        .send()
        .await
        .map_err(|_| "模型连接失败，请检查服务地址和设置")?;
    if !response.status().is_success() {
        return Err(format!(
            "模型服务返回 {}，请检查模型、权限和额度",
            response.status()
        ));
    }
    let bytes = response_bytes(&mut response).await?;
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| "模型返回格式无效")?;
    let answer = if req.provider == Provider::Local {
        body["message"]["content"].as_str()
    } else {
        body["output"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v["content"].as_array())
            .flatten()
            .find(|c| c["type"] == "output_text")
            .and_then(|part| part["text"].as_str())
    };
    answer.map(str::to_owned).ok_or_else(|| {
        if split.is_some() {
            "模型没有返回拆分结果".into()
        } else {
            "模型没有返回组件代码".into()
        }
    })
}

async fn response_bytes(response: &mut reqwest::Response) -> Result<Vec<u8>> {
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| "模型回复中断")? {
        if chunk.len() > MAX_RESPONSE - bytes.len() {
            return Err("模型回复过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn configure_native_agent(
    window: WebviewWindow,
    endpoint: String,
    key: String,
    forget: bool,
) -> Result<String> {
    trusted(&window)?;
    native_agent::configure(&endpoint, &key, forget)
}

#[tauri::command]
pub async fn generate_component(
    window: WebviewWindow,
    jobs: State<'_, Jobs>,
    request: Request,
    native: Option<native_agent::Options>,
    extraction: Option<extraction::Extraction>,
) -> Result<Generation> {
    trusted(&window)?;
    if request.brief.trim().is_empty()
        || request.brief.len() > 16000
        || request.source.len() + request.reference_source.len() > 1024 * 1024
        || request.examples.len() > 32000
        || request.images.len() > 10
        || request.model.len() > 160
    {
        return Err("请缩短输入或减少参考帧".into());
    }
    if request.model.trim_start().starts_with('-') || request.model.chars().any(char::is_control) {
        return Err("模型名称无效".into());
    }
    for image in &request.images {
        image_data(image)?;
    }
    let split = extraction.as_ref();
    if let Some(task) = split {
        task.validate(&request)?;
    }
    let (send, mut cancel) = oneshot::channel();
    let (finished, done) = oneshot::channel();
    {
        let mut running = jobs.0.lock().map_err(|_| "任务不可用")?;
        if running.is_some() {
            return Err("上一个任务仍在生成".into());
        }
        *running = Some(Job {
            id: request.id.clone(),
            cancel: Some(send),
            finished: done,
        });
    }
    let run = async {
        emit_stage(&window, &request.id, "read.started");
        emit_stage(&window, &request.id, "work.started");
        let output = match request.provider {
            Provider::Native => {
                native_agent::run(
                    &request,
                    native.as_ref().ok_or("请设置 Studio Agent")?,
                    &window,
                    split,
                )
                .await
            }
            Provider::Codex => run_codex(&request, &window, split).await,
            Provider::Antigravity => antigravity::run(&request, &window, split).await,
            Provider::Local | Provider::Cloud => {
                let mut client = Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .connect_timeout(Duration::from_secs(10));
                if request.provider == Provider::Local {
                    client = client.no_proxy();
                }
                let client = client.build().map_err(|_| "模型服务不可用")?;
                match split {
                    Some(_) => http_reply(&request, &client, split).await,
                    None => run_http(&request, &client).await,
                }
            }
            _ => agent_cli::run(&request, &window, split).await,
        }?;
        if let Some(task) = split {
            return task
                .result(&request.source, &output)
                .map(Generation::Extraction);
        }
        if !request.provider.supports_edits() {
            return Ok(Generation::Page(output));
        }
        if request.source.is_empty() && request.provider != Provider::Native {
            model_output(&output).map(Generation::Page)
        } else {
            draft_result(&request.source, &output)
        }
    };
    let result = tokio::select! {
        biased;
        _=&mut cancel=>Err("已取消生成".into()),
        _=tokio::time::sleep(Duration::from_secs(300))=>Err("生成超时，草稿已保留".into()),
        value=run=>value,
    };
    let mut running = jobs.0.lock().map_err(|_| "任务不可用")?;
    let completed = running
        .take_if(|job| job.id == request.id)
        .is_some_and(|job| job.cancel.is_some());
    drop(running);
    let _ = finished.send(());
    if !completed {
        return Err("已取消生成".into());
    }
    if (split.is_some() && result.is_ok())
        || request.provider != Provider::Native
            && matches!(
                result,
                Ok(Generation::Page(_) | Generation::Action { .. } | Generation::Edit { .. })
            )
    {
        emit_stage(&window, &request.id, "turn.completed");
    }
    result
}

#[tauri::command]
pub fn cancel_generation(window: WebviewWindow, jobs: State<'_, Jobs>, id: String) -> Result<()> {
    trusted(&window)?;
    let mut running = jobs.0.lock().map_err(|_| "任务不可用")?;
    if let Some(cancel) = running
        .as_mut()
        .filter(|job| job.id == id)
        .and_then(|job| job.cancel.take())
    {
        let _ = cancel.send(());
    }
    Ok(())
}
#[tauri::command]
pub fn open_reference(window: WebviewWindow, url: String) -> Result<()> {
    use std::os::windows::process::CommandExt;
    trusted(&window)?;
    let target = reqwest::Url::parse(&url).map_err(|_| "链接无效")?;
    if !matches!(target.scheme(), "https" | "http")
        || !target.has_host()
        || !target.username().is_empty()
        || target.password().is_some()
    {
        return Err("链接无效".into());
    }
    std::process::Command::new("rundll32.exe")
        .args(["url.dll,FileProtocolHandler", target.as_str()])
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|_| "无法打开浏览器")?;
    Ok(())
}

#[tauri::command]
pub async fn load_reference(window: WebviewWindow, url: String) -> Result<Value> {
    trusted(&window)?;
    let target = reqwest::Url::parse(&url).map_err(|_| "参考链接无效")?;
    if !matches!(target.scheme(), "https" | "http")
        || target.password().is_some()
        || !target.username().is_empty()
    {
        return Err("请使用公开网页或图片链接".into());
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .user_agent("PersonalDesignStudio")
        .build()
        .map_err(|_| "无法连接")?;
    let public_post =
        target.host_str() == Some("cdn.syndication.twimg.com") && target.path() == "/tweet-result";
    let mut reply = client
        .get(target)
        .send()
        .await
        .map_err(|_| "参考链接无法访问，可以改传文件")?;
    if !reply.status().is_success() {
        return Err("请使用可直接打开的最终链接，或上传截图和代码".into());
    }
    let mime = reply
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .to_owned();
    if !(public_post && mime == "application/json")
        && !matches!(
            mime.as_str(),
            "image/png"
                | "image/jpeg"
                | "image/webp"
                | "image/gif"
                | "video/mp4"
                | "video/webm"
                | "text/html"
                | "text/plain"
                | "text/css"
                | "application/javascript"
                | "text/javascript"
        )
    {
        return Err("请上传图片、视频或源码文件".into());
    }
    let mut body = vec![];
    while let Some(chunk) = reply.chunk().await.map_err(|_| "下载中断")? {
        if chunk.len() > 32 * 1024 * 1024 - body.len() {
            return Err("请截取小于 32 MB 的参考片段".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(json!({"mime":mime,"bytes":STANDARD.encode(body)}))
}
