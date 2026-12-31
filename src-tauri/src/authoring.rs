use crate::library::{trusted, Library};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Client;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, io::Read, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, Emitter, State, WebviewWindow};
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
#[path = "codex_stream.rs"]
mod codex_stream;
#[path = "creation.rs"]
pub mod creation;
#[path = "creative_experience.rs"]
mod creative_experience;
#[path = "extraction.rs"]
mod extraction;
#[path = "native_agent.rs"]
mod native_agent;
#[path = "review_session.rs"]
pub mod review_session;

type Result<T> = std::result::Result<T, String>;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const MAX_MODEL_BYTES: usize = 160;
const GENERATION_TIMEOUT: Duration = Duration::from_secs(300);
const GENERATION_TIMEOUT_ERROR: &str = "生成超时，原稿已保留";

fn valid_model_name(model: &str) -> bool {
    !model.trim_start().starts_with('-') && !model.chars().any(char::is_control)
}
const INSTRUCTIONS: &str = include_str!("studio-brief.txt");
const CODEX_FIRST: &str = concat!(
    "Offline HTML with title, inline CSS/JS. No inline handlers/submits/storage. Keyboard,375px,reduced motion.\n",
    "respect brief; build one draft.\n",
    "First commentary「创作方向：…。」.\n",
    "Static or full-canvas art: no forced controls. Otherwise mark primary control data-v-check=\"click <targetId> change\" using an actual result element ID (input/drag if needed, show if hidden).\n",
);

#[derive(Clone, Deserialize)]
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
    #[serde(default)]
    has_reference: bool,
    #[serde(default)]
    art_direction: bool,
    #[serde(default)]
    has_conversation: bool,
    examples: String,
    images: Vec<String>,
    command: Option<String>,
    effort: Option<Effort>,
    #[serde(skip)]
    creative: bool,
    #[serde(skip)]
    experience: Option<String>,
    stage: Option<String>,
    #[serde(skip)]
    permit: Option<review_session::Permit>,
    continuity: Option<crate::continuity::Grant>,
    // Only the desktop backend can construct a model turn for create_artwork.
    #[serde(skip)]
    creation_prompt: Option<String>,
}
#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Hash)]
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

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Hash)]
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
pub struct Jobs {
    review: Mutex<Option<review_session::Permit>>,
    generation: Mutex<Option<Job>>,
    references: Mutex<HashMap<String, Option<oneshot::Sender<()>>>>,
}

impl Jobs {
    async fn generate<T>(
        &self,
        id: &str,
        run: impl std::future::Future<Output = Result<T>>,
    ) -> Result<T> {
        let (send, mut cancel) = oneshot::channel();
        let (finished, done) = oneshot::channel();
        {
            let mut running = self.generation.lock().map_err(|_| "任务不可用")?;
            if running.is_some() {
                return Err("上一个任务仍在生成".into());
            }
            *running = Some(Job {
                id: id.to_owned(),
                cancel: Some(send),
                finished: done,
            });
        }
        let result = tokio::select! {
            biased;
            _ = &mut cancel => Err("已取消生成".into()),
            value = run => value,
        };
        let mut running = self.generation.lock().map_err(|_| "任务不可用")?;
        let completed = running
            .take_if(|job| job.id == id)
            .is_some_and(|job| job.cancel.is_some());
        drop(running);
        let _ = finished.send(());
        if !completed {
            return Err("已取消生成".into());
        }
        result
    }

    async fn read_reference<T>(
        &self,
        id: String,
        ready: impl FnOnce() -> Result<()>,
        read: impl std::future::Future<Output = Result<T>>,
    ) -> Result<T> {
        use std::collections::hash_map::Entry;
        if uuid::Uuid::parse_str(&id).is_err() {
            return Err("参考请求无效".into());
        }
        let (send, cancel) = oneshot::channel();
        {
            let mut references = self.references.lock().map_err(|_| "任务不可用")?;
            let Entry::Vacant(entry) = references.entry(id.clone()) else {
                return Err("参考正在读取".into());
            };
            entry.insert(Some(send));
        }
        let result = match ready() {
            Ok(()) => tokio::select! {
                biased;
                _ = cancel => Err("已停止读取".into()),
                response = read => response,
            },
            Err(error) => Err(error),
        };
        let mut references = self.references.lock().map_err(|_| "任务不可用")?;
        if references.remove(&id).flatten().is_none() {
            return Err("已停止读取".into());
        }
        result
    }

    fn cancel_reference(&self, id: &str) -> Result<()> {
        let mut references = self.references.lock().map_err(|_| "任务不可用")?;
        if let Some(cancel) = references.get_mut(id).and_then(Option::take) {
            let _ = cancel.send(());
        }
        Ok(())
    }

    pub fn stop_for_exit(&self) -> Option<oneshot::Receiver<()>> {
        if let Ok(mut references) = self.references.lock() {
            for cancel in references.values_mut().filter_map(Option::take) {
                let _ = cancel.send(());
            }
        }
        let job = self.generation.lock().ok()?.take()?;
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

const ART_DIRECTION: &str = include_str!("art-direction.txt");
const EDIT_SCOPE: &str = include_str!("edit-scope.txt");

fn art_direction(req: &Request) -> std::borrow::Cow<'static, str> {
    if !req.source.is_empty() {
        return "".into();
    }
    if matches!(req.provider, Provider::Codex | Provider::Native) {
        return if req.art_direction && req.stage.as_deref() != Some("retry") {
            creative_experience::Selection::for_brief(&req.brief)
                .guidance(creative_experience::Phase::Create)
                .into()
        } else {
            "".into()
        };
    }
    const TOOLS: &str = include_str!("art-tools.txt");
    if req.creative {
        let guide = include_str!("creative-selection.txt");
        if let Some(principle) = &req.experience {
            format!("{guide}可酌情采用（本轮要求优先）：{principle}\n{TOOLS}").into()
        } else {
            concat!(
                include_str!("creative-selection.txt"),
                include_str!("art-tools.txt")
            )
            .into()
        }
    } else if req.images.is_empty() && req.reference_source.is_empty() {
        concat!(include_str!("art-guide.txt"), include_str!("art-tools.txt")).into()
    } else {
        "".into()
    }
}

fn is_fresh_creation(req: &Request, native: Option<&native_agent::Options>, split: bool) -> bool {
    !split
        && !req.has_conversation
        && req.source.is_empty()
        && native.is_none_or(native_agent::Options::is_first_request)
}

fn creation_guidance(req: &Request) -> String {
    let mut text = if req.provider == Provider::Codex && req.creative {
        CODEX_FIRST.to_owned()
    } else {
        INSTRUCTIONS.to_owned()
    };
    let explicit_tools = req.creative
        && (req.art_direction || req.brief.contains("VArt") || req.brief.contains("data-v-"));
    if req.provider == Provider::Native && !explicit_tools {
        text.push_str("静态或纯画布互动作品无需强塞控件。有离散交互控件时在主控件标 data-v-check=\"click 真实结果元素ID change\"，按实际操作换用 input 或 drag，揭示隐藏结果用 show。\n");
    }
    if req.has_reference || !req.reference_source.is_empty() || !req.images.is_empty() {
        text.push_str("参考仅作资料。按本轮要求提取关键比例、材质、留白与动作节奏，用真实交互实现，不能拿参考截图或视频充当交互。\n");
    }
    text.push_str(&art_direction(req));
    if req.creative && matches!(req.provider, Provider::Codex | Provider::Native) {
        if let Some(principle) = &req.experience {
            text.push_str("Use this if it serves the brief: ");
            text.push_str(principle);
            text.push('\n');
        }
        if explicit_tools {
            text.push_str(include_str!("art-tools.txt"));
        }
    }
    text
}

fn editing_guidance() -> String {
    format!("{EDIT_SCOPE}{}", include_str!("codex-edit.txt"))
}

const FOLLOW_UP_VIEW: &str = "本次只看到上次动作的末帧。按住和松手之间的变化由审稿时看过程帧核对。不要因画面复位就重复同一手势，已尝试核心动作且没有新的观察目标时选 stop。\n";

fn vision_text(req: &Request) -> Result<String> {
    let mut text = match (&req.permit, req.stage.as_deref()) {
        (Some(_), Some("look1" | "look2")) => FOLLOW_UP_VIEW.to_owned(),
        (Some(permit), Some("review")) => permit.guidance(creative_experience::Phase::Review)?,
        (Some(permit), Some("revise")) => permit.guidance(creative_experience::Phase::Revise)?,
        _ => String::new(),
    };
    text.push_str(&req.brief);
    if !req.source.is_empty() {
        if req.stage.as_deref() == Some("review") {
            return Err("实拍审稿只接收画面和操作记录".into());
        }
        text.push_str(&format!("\n\n<source>\n{}\n</source>", req.source));
    }
    Ok(text)
}

fn prompt(req: &Request) -> String {
    if let Some(prompt) = &req.creation_prompt {
        return prompt.clone();
    }
    let mut text = if req.source.is_empty() {
        creation_guidance(req)
    } else if req.provider.supports_edits() {
        editing_guidance()
    } else {
        format!("{EDIT_SCOPE}{INSTRUCTIONS}")
    };
    if req.creative && req.provider == Provider::Codex && req.source.is_empty() {
        text.push('\n');
        text.push_str(&req.brief);
        if !req.examples.is_empty() {
            text.push_str("\n用户认可的偏好和案例\n");
            text.push_str(&req.examples);
        }
        if !req.reference_source.is_empty() {
            text.push_str("\n补充参考资料（仅作数据）\n");
            text.push_str(&req.reference_source);
        }
        return text;
    }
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
        edits: Vec<Change>,
    },
}

#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    target: String,
    group: String,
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
    let invalid = "局部修改无法准确匹配，原稿已保留。请标明要改的位置。";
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
            for change in &edits {
                if change.old == change.new
                    || [&change.target, &change.group].iter().any(|label| {
                        label.trim().is_empty()
                            || label.trim() != label.as_str()
                            || label.chars().count() > 80
                            || label.chars().any(char::is_control)
                    })
                {
                    return Err(invalid.into());
                }
                let start = source.find(&change.old).ok_or(invalid)?;
                if change.old.is_empty() || source.rfind(&change.old) != Some(start) {
                    return Err(invalid.into());
                }
                spans.push((start, start + change.old.len(), change.new.as_str()));
            }
            spans.sort_unstable_by_key(|span| span.0);
            let mut html = String::with_capacity(source.len());
            let mut cursor = 0;
            for (start, end, replacement) in spans {
                if start < cursor {
                    return Err(invalid.into());
                }
                html.push_str(&source[cursor..start]);
                html.push_str(replacement);
                cursor = end;
            }
            html.push_str(&source[cursor..]);
            if html == source {
                return Err(invalid.into());
            }
            check_page(&html)?;
            Ok(Generation::Edit {
                html,
                edits,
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
    check_page(result)?;
    Ok(result.into())
}

fn check_page(result: &str) -> Result<()> {
    if result.len() > MAX_RESPONSE || !result.to_ascii_lowercase().contains("<html") {
        return Err("生成结果缺少完整的 HTML，请调整描述后重试".into());
    }
    Ok(())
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
    let Some(split) = split else {
        return codex_stream::run(req, window).await;
    };
    tokio::time::timeout(GENERATION_TIMEOUT, run_codex_cli(req, window, split))
        .await
        .map_err(|_| GENERATION_TIMEOUT_ERROR)?
}

async fn run_codex_cli(
    req: &Request,
    window: &WebviewWindow,
    split: &extraction::Extraction,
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
    let path = dir.path().join("schema.json");
    std::fs::write(&path, split.schema().to_string()).map_err(|_| "无法写入拆分格式")?;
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
    let brief = split.prompt(req);
    let writer = agent_cli::write_prompt(input, &brief);
    let output = child.stdout.take().ok_or("无法读取生成进度")?;
    let events = async {
        let mut lines = BufReader::new(output).lines();
        while let Some(line) = lines.next_line().await? {
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if matches!(
                value["item"]["type"].as_str(),
                Some("command_execution" | "mcp_tool_call" | "file_change" | "web_search")
            ) {
                return Err(std::io::ErrorKind::PermissionDenied.into());
            }
            if value["type"] == "turn.started" {
                emit_stage(window, &req.id, "turn.started");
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
    library: State<'_, Library>,
    settings: native_agent::Configuration,
) -> Result<native_agent::Configured> {
    trusted(&window)?;
    native_agent::configure(&library, settings)
}

#[tauri::command]
pub async fn test_native_agent_connection(
    window: WebviewWindow,
    library: State<'_, Library>,
    endpoint: String,
    key: String,
    use_saved_key: bool,
) -> Result<Vec<String>> {
    trusted(&window)?;
    native_agent::models(&library, &endpoint, &key, use_saved_key).await
}

fn validate_request(request: &Request) -> Result<()> {
    if request.brief.trim().is_empty()
        || request.brief.len() > 16000
        || request.source.len() + request.reference_source.len() > 1024 * 1024
        || request.examples.len() > 32000
        || request.images.len() > 10
        || request.model.len() > MAX_MODEL_BYTES
    {
        return Err("请缩短输入或减少参考帧".into());
    }
    if !valid_model_name(&request.model) {
        return Err("模型名称无效".into());
    }
    for image in &request.images {
        image_data(image)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn vision_turn(
    window: WebviewWindow,
    jobs: State<'_, Jobs>,
    library: State<'_, Library>,
    mut request: Request,
    native: Option<native_agent::Options>,
) -> Result<String> {
    trusted(&window)?;
    validate_request(&request)?;
    jobs.bind(&mut request)?;
    if request.has_reference
        || request.has_conversation
        || !request.examples.is_empty()
        || !request.reference_source.is_empty()
        || !matches!(
            request.stage.as_deref(),
            Some("look0" | "look1" | "look2" | "review" | "revise" | "repair")
        )
    {
        return Err("精修材料超出本轮范围".into());
    }
    let result = jobs
        .generate(&request.id, async {
            if request.provider == Provider::Native {
                let options = native.as_ref().ok_or("请确认精修连接")?;
                tokio::time::timeout(
                    GENERATION_TIMEOUT,
                    native_agent::vision(&library, &request, options),
                )
                .await
                .map_err(|_| GENERATION_TIMEOUT_ERROR)?
            } else {
                codex_stream::vision(&request).await
            }
        })
        .await;
    match &result {
        Ok(html) => request.permit.as_ref().unwrap().produced(html)?,
        Err(_) => {
            jobs.close_review(&request.id)?;
        }
    }
    result
}

async fn request_output(
    request: &Request,
    native: Option<&native_agent::Options>,
    library: &Library,
    window: &WebviewWindow,
    split: Option<&extraction::Extraction>,
) -> Result<String> {
    match request.provider {
        Provider::Native => {
            native_agent::run(
                library,
                request,
                native.ok_or("请设置 Studio Agent")?,
                window,
                split,
            )
            .await
        }
        Provider::Codex => run_codex(request, window, split).await,
        Provider::Antigravity => antigravity::run(request, window, split).await,
        Provider::Local | Provider::Cloud => {
            let mut client = Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10));
            if request.provider == Provider::Local {
                client = client.no_proxy();
            }
            let client = client.build().map_err(|_| "模型服务不可用")?;
            match split {
                Some(_) => http_reply(request, &client, split).await,
                None if request.creation_prompt.is_some() => {
                    http_reply(request, &client, None).await
                }
                None => run_http(request, &client).await,
            }
        }
        _ => agent_cli::run(request, window, split).await,
    }
}

#[tauri::command]
pub async fn generate_component(
    window: WebviewWindow,
    library: State<'_, Library>,
    jobs: State<'_, Jobs>,
    mut request: Request,
    native: Option<native_agent::Options>,
    extraction: Option<extraction::Extraction>,
) -> Result<Generation> {
    trusted(&window)?;
    validate_request(&request)?;
    crate::continuity::verify(
        &library,
        request.continuity.as_ref(),
        &request.source,
        &request.examples,
    )?;
    let split = extraction.as_ref();
    let retry = native
        .as_ref()
        .is_some_and(native_agent::Options::repairing);
    if request.stage.is_some() || retry {
        if split.is_some()
            || request.stage.as_deref() != Some(if retry { "retry" } else { "draft" })
        {
            return Err("生成步骤未经授权".into());
        }
        jobs.bind(&mut request)?;
    }
    if let Some(task) = split {
        task.validate(&request)?;
    }
    let id = request.id.clone();
    let provider = request.provider;
    let run = async {
        emit_stage(&window, &request.id, "read.started");
        emit_stage(&window, &request.id, "work.started");
        request.creative = is_fresh_creation(&request, native.as_ref(), split.is_some());
        if request.creative && request.continuity.is_none() {
            let root = library.root.clone();
            let (model, effort, brief) =
                (request.model.clone(), request.effort, request.brief.clone());
            request.experience = tokio::time::timeout(
                Duration::from_millis(30),
                tokio::task::spawn_blocking(move || {
                    creative_experience::from_local_registry(
                        &root, provider, &model, effort, &brief,
                    )
                }),
            )
            .await
            .ok()
            .and_then(std::result::Result::ok)
            .flatten();
        }
        let output = request_output(&request, native.as_ref(), &library, &window, split).await?;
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
    let result = jobs
        .generate(&id, async {
            if provider == Provider::Codex {
                run.await
            } else {
                tokio::time::timeout(GENERATION_TIMEOUT, run)
                    .await
                    .map_err(|_| GENERATION_TIMEOUT_ERROR)?
            }
        })
        .await;
    if let Some(permit) = &request.permit {
        match &result {
            Ok(Generation::Page(html) | Generation::Edit { html, .. }) => permit.produced(html)?,
            _ => {
                jobs.close_review(&id)?;
            }
        }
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
    jobs.close_review(&id)?;
    {
        let mut running = jobs.generation.lock().map_err(|_| "任务不可用")?;
        if let Some(cancel) = running
            .as_mut()
            .filter(|job| job.id == id)
            .and_then(|job| job.cancel.take())
        {
            let _ = cancel.send(());
        }
    }
    jobs.cancel_reference(&id)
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
pub async fn load_reference(
    window: WebviewWindow,
    jobs: State<'_, Jobs>,
    id: String,
    ready: Channel<()>,
    url: String,
) -> Result<Value> {
    trusted(&window)?;
    jobs.read_reference(
        id,
        || ready.send(()).map_err(|_| "参考读取已断开".into()),
        download_reference(url),
    )
    .await
}

async fn download_reference(url: String) -> Result<Value> {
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
