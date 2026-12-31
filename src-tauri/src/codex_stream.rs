use super::{
    agent_cli, agent_stream, emit_stage, prompt, Request, Result, GENERATION_TIMEOUT, MAX_RESPONSE,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    time::{Duration, Instant},
};
use tauri::{Emitter, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::time::{timeout_at, Instant as TokioInstant};

const MAX_STREAM_TIME: Duration = Duration::from_secs(15 * 60);
const BASE_INSTRUCTIONS: &str = "仅使用当前对话提供的资料，在回复中直接完成请求。";
const DEVELOPER_INSTRUCTIONS: &str =
    "不调用工具，不读写文件，不访问网络。HTML 中的 JavaScript 和 VArt 由用户打开作品时在本地运行。";

struct TurnDeadline {
    last_output: TokioInstant,
    limit: TokioInstant,
}

impl TurnDeadline {
    fn new(started: TokioInstant) -> Self {
        Self {
            last_output: started,
            limit: started + MAX_STREAM_TIME,
        }
    }

    fn received(&mut self, delta: &str, now: TokioInstant) {
        if !delta.trim().is_empty() {
            self.last_output = now;
        }
    }

    fn next(&self) -> (TokioInstant, &'static str) {
        let idle = self.last_output + GENERATION_TIMEOUT;
        if self.limit <= idle {
            (self.limit, "生成超时，已达到本轮生成时限")
        } else {
            (idle, "生成超时，长时间未收到新内容")
        }
    }
}

async fn write_request(
    input: &mut (impl tokio::io::AsyncWrite + Unpin),
    bytes: &[u8],
    timeout: Duration,
) -> Result<()> {
    tokio::time::timeout(timeout, input.write_all(bytes))
        .await
        .map_err(|_| "生成超时，未能向 Codex 发送请求")?
        .map_err(|_| "Codex 通信中断".into())
}

struct Session {
    _child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Session {
    async fn launch(req: &Request, dir: &Path, disabled: &[String]) -> Option<Self> {
        let mut command = agent_cli::resolve(req.provider, req.command.as_deref())?.command(dir);
        // The standalone server loads user configuration. Keep this creative
        // task on a fresh, tool-free thread even when that configuration has tools.
        command.args(["app-server", "--stdio"]);
        for feature in [
            "shell_tool",
            "unified_exec",
            "apps",
            "hooks",
            "multi_agent",
            "plugins",
            "computer_use",
            "in_app_browser",
            "in_app_local_automation",
            "in_app_chat",
            "image_generation",
            "memories",
            "external_agent_memory_import",
        ] {
            command.args(["--disable", feature]);
        }
        command.args([
            "-c",
            "project_doc_max_bytes=0",
            "-c",
            r#"web_search="disabled""#,
        ]);
        for name in disabled {
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
            {
                return None;
            }
            command.args(["-c", &format!("mcp_servers.{name}.enabled=false")]);
        }
        let mut child = command.spawn().ok()?;
        let input = child.stdin.take()?;
        let output = BufReader::new(child.stdout.take()?);
        let mut session = Self {
            _child: child,
            input,
            output,
        };
        session.call(1, "initialize", json!({
            "clientInfo": {"name":"velora","title":"Velora","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true,"optOutNotificationMethods":[
                "item/reasoning/textDelta","item/reasoning/summaryTextDelta",
                "item/reasoning/summaryPartAdded","item/commandExecution/outputDelta"
            ]}
        })).await.ok()?;
        session
            .send(json!({"method":"initialized","params":{}}))
            .await
            .ok()?;
        Some(session)
    }

    async fn send(&mut self, request: Value) -> Result<()> {
        let mut bytes = request.to_string().into_bytes();
        bytes.push(b'\n');
        write_request(&mut self.input, &bytes, GENERATION_TIMEOUT).await
    }

    async fn read(output: &mut (impl tokio::io::AsyncBufRead + Unpin)) -> Result<Value> {
        let mut line = Vec::new();
        output
            .take((MAX_RESPONSE + 1) as u64)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| "Codex 回复中断")?;
        if line.is_empty() || line.len() > MAX_RESPONSE {
            return Err("Codex 回复中断或过大".into());
        }
        serde_json::from_slice(&line).map_err(|_| "Codex 回复格式无效".into())
    }

    async fn call(&mut self, id: u32, method: &str, params: Value) -> Result<Value> {
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        loop {
            let mut message = Self::read(&mut self.output).await?;
            if message["method"].is_string() && !message["id"].is_null() {
                return Err("Codex 请求了未启用的操作".into());
            }
            if message["id"] == id {
                return if let Some(result) = message.get_mut("result") {
                    Ok(result.take())
                } else {
                    Err("Codex 无法准备创作会话".into())
                };
            }
        }
    }

    async fn enabled_servers(&mut self, dir: &Path) -> Option<Vec<String>> {
        let message = self
            .call(2, "config/read", json!({"cwd":dir,"includeLayers":false}))
            .await
            .ok()?;
        let config = message.get("config")?.as_object()?;
        let features = config.get("features")?.as_object()?;
        if config
            .get("openai_base_url")
            .is_some_and(|value| !value.is_null())
            || ["shell_tool", "unified_exec", "apps", "hooks", "plugins"]
                .iter()
                .any(|key| features.get(*key) != Some(&Value::Bool(false)))
            || config.get("web_search").and_then(Value::as_str) != Some("disabled")
        {
            return None;
        }
        match config.get("mcp_servers") {
            None | Some(Value::Null) => Some(Vec::new()),
            Some(Value::Object(map)) => Some(
                map.iter()
                    .filter(|(_, value)| value["enabled"] != false)
                    .map(|(name, _)| name.clone())
                    .collect(),
            ),
            _ => None,
        }
    }
}

#[derive(Default)]
pub(super) struct DraftSignals {
    started: bool,
    style: bool,
    layout: bool,
    interaction: bool,
}

impl DraftSignals {
    pub(super) fn update(&mut self, text: &str, mut emit: impl FnMut(&'static str)) {
        if self.interaction {
            return;
        }
        let text = text.trim_start();
        let text = text
            .strip_prefix("```html")
            .or_else(|| text.strip_prefix("```json"))
            .or_else(|| text.strip_prefix("```"))
            .unwrap_or(text)
            .trim_start();
        let normalized = text.to_ascii_lowercase();
        let html = normalized.starts_with("<!doctype html")
            || normalized
                .strip_prefix("<html")
                .is_some_and(|rest| rest.starts_with('>') || rest.starts_with(char::is_whitespace));
        let edits = text.starts_with('{') && text.contains("\"edits\"");
        if !html && !edits {
            return;
        }
        if !self.started {
            self.started = true;
            emit("draft.started");
        }
        if !self.style
            && !self.layout
            && html
            && normalized.split_once("<style").is_some_and(|(_, style)| {
                let style = style.split("</style>").next().unwrap_or(style);
                style.contains('{') && style.contains(':')
            })
        {
            self.style = true;
            emit("draft.style");
        }
        let body = normalized
            .split_once("<body")
            .and_then(|(_, body)| body.split_once('>'))
            .map(|(_, body)| body);
        if !self.layout
            && body.is_some_and(|body| {
                ["<main", "<section", "<article", "<div", "<nav", "<header"]
                    .iter()
                    .any(|tag| body.contains(tag))
            })
        {
            self.layout = true;
            emit("draft.layout");
        }
        if !self.interaction
            && self.layout
            && body.is_some_and(|body| {
                body.split_once("<script")
                    .and_then(|(_, script)| script.split_once('>'))
                    .is_some_and(|(_, code)| {
                        code.contains("addeventlistener(") || code.contains(".onclick")
                    })
            })
        {
            self.interaction = true;
            emit("draft.interaction");
        }
    }
}

pub(super) fn direction(text: &str) -> Option<&str> {
    text.trim()
        .strip_prefix("创作方向：")
        .map(str::trim)
        .filter(|text| {
            !text.is_empty()
                && text.chars().count() <= 80
                && !text.contains(['\r', '\n', '<', '>', '`'])
        })
}

fn streamed_direction(text: &str) -> Option<&str> {
    let text = text.trim_start();
    let end = text.find(['。', '！', '？', '\r', '\n'])?;
    let mark = text[end..].chars().next()?;
    if matches!(mark, '\r' | '\n') {
        return None;
    }
    direction(&text[..end + mark.len_utf8()])
}

pub(super) fn emit_direction(window: &WebviewWindow, req: &Request, text: &str, sent: &mut bool) {
    if !*sent {
        if let Some(direction) = direction(text) {
            *sent = true;
            send_direction(window, req, direction);
        }
    }
}

fn send_direction(window: &WebviewWindow, req: &Request, direction: &str) {
    let _ = window.emit(
        "studio-generation",
        json!({"id":req.id,"stage":"design.direction","direction":direction}),
    );
}

pub(super) fn creative_prompt(req: &Request) -> String {
    if req.creative || !req.source.is_empty() {
        return prompt(req);
    }
    format!(
        "收到创作任务后，先根据需求和参考确定一个具体的画面布局或交互安排。一旦有这个决定，在展开其余细节和生成草稿前，立即通过 commentary 给用户一句「创作方向：……。」（最多 80 字，只发一次）。只说已经确定的设计安排，省略推理、工具、命令和文件操作，不要求用户确认。最终输出仍遵循下面的格式，不包含这句说明。\n{}",
        prompt(req)
    )
}

#[derive(Default)]
struct Message {
    text: String,
    phase: Option<String>,
}

fn isolated_thread_id(response: &Value) -> Option<&str> {
    if response["isolatedDynamicTools"] != true
        || response["sandbox"]["type"] != "readOnly"
        || response["sandbox"]["networkAccess"] != false
        || response["approvalPolicy"] != "never"
        || response["thread"]["ephemeral"] != true
        || !response["instructionSources"].as_array()?.is_empty()
    {
        return None;
    }
    response["thread"]["id"]
        .as_str()
        .filter(|id| !id.is_empty())
}

fn blocked_item(item: &Value) -> bool {
    matches!(
        item["type"].as_str(),
        Some(
            "commandExecution"
                | "mcpToolCall"
                | "dynamicToolCall"
                | "fileChange"
                | "webSearch"
                | "imageGeneration"
                | "collabAgentToolCall"
        )
    )
}

// A review is an explicitly requested, standalone turn. Do not merge the usual
// creation/edit instructions, other attachments or history into this packet.
fn vision_prompt(req: &Request) -> Result<String> {
    if req.provider != super::Provider::Codex
        || req.model.is_empty()
        || req.model.trim() != req.model
        || uuid::Uuid::parse_str(&req.id).is_err()
        || !matches!(req.command.as_deref(), None | Some("codex"))
        || req.has_reference
        || req.has_conversation
        || !req.examples.is_empty()
        || !req.reference_source.is_empty()
    {
        return Err("请为精修单独选择内置 Codex 和明确的模型".into());
    }
    super::vision_text(req)
}

async fn account(session: &mut Session) -> Result<String> {
    let response = session
        .call(5, "account/read", json!({"refreshToken":false}))
        .await?;
    account_identity(&response)
}

fn account_identity(response: &Value) -> Result<String> {
    let info = &response["account"];
    let id = response["userId"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or("无法确认 Codex 账号，已停止")?;
    Ok(json!([
        id,
        info["type"],
        info["email"],
        info["workspaceName"],
        info["planType"]
    ])
    .to_string())
}

pub(super) async fn review_account(req: &Request) -> Result<String> {
    let dir = tempfile::tempdir().map_err(|_| "无法建立任务目录")?;
    tokio::time::timeout(Duration::from_secs(8), async {
        let mut session = Session::launch(req, dir.path(), &[])
            .await
            .ok_or("无法确认 Codex 连接")?;
        account(&mut session).await
    })
    .await
    .map_err(|_| "无法确认 Codex 账号")?
}

pub(super) async fn vision(req: &Request) -> Result<String> {
    run_turn(req, vision_prompt(req)?, None).await
}

pub(super) async fn run(req: &Request, window: &WebviewWindow) -> Result<String> {
    run_turn(req, creative_prompt(req), Some(window)).await
}

fn turn_input(text: String, images: Vec<std::path::PathBuf>) -> Vec<Value> {
    let mut input = Vec::with_capacity(images.len() + 1);
    for image in images {
        input.push(json!({"type":"localImage","path":image}));
    }
    input.push(json!({"type":"text","text":text,"text_elements":[]}));
    input
}

async fn run_turn(req: &Request, text: String, window: Option<&WebviewWindow>) -> Result<String> {
    let dir = tempfile::tempdir().map_err(|_| "无法建立任务目录")?;
    let configured = tokio::time::timeout(Duration::from_secs(8), async {
        let mut session = Session::launch(req, dir.path(), &[]).await?;
        let enabled = session.enabled_servers(dir.path()).await?;
        if !enabled.is_empty() {
            drop(session);
            session = Session::launch(req, dir.path(), &enabled).await?;
            if !session.enabled_servers(dir.path()).await?.is_empty() {
                return None;
            }
        }
        let mut params = json!({
            "cwd":dir.path(), "ephemeral":true, "approvalPolicy":"never", "sandbox":"read-only",
            "modelProvider":"openai", "serviceName":"velora",
            "isolatedDynamicTools":true,"environments":[],"dynamicTools":[],
            "baseInstructions":BASE_INSTRUCTIONS,"developerInstructions":DEVELOPER_INSTRUCTIONS
        });
        if !req.model.trim().is_empty() {
            params["model"] = json!(req.model.trim());
        }
        let thread = session.call(3, "thread/start", params).await.ok()?;
        Some((session, thread))
    })
    .await
    .ok()
    .flatten();
    let isolation_error = "Codex 无法确认无工具的只读创作会话，请检查 CLI 版本或配置";
    let (mut session, thread) = configured.ok_or(isolation_error)?;
    let thread_id = isolated_thread_id(&thread).ok_or(isolation_error)?;
    if (window.is_none() || req.permit.is_some())
        && thread["model"].as_str() != Some(req.model.as_str())
    {
        return Err("Codex 未确认所选模型，已停止精修".into());
    }
    if let Some(window) = window {
        emit_stage(window, &req.id, "work.connected");
    }
    let input = turn_input(text, agent_cli::frame_paths(dir.path(), &req.images)?);
    let mut params = json!({
        "threadId":thread_id, "input":input, "summary":"none", "approvalPolicy":"never",
        "sandboxPolicy":{"type":"readOnly","networkAccess":false}
    });
    if let Some(effort) = req.effort {
        params["effort"] = json!(effort.as_str());
    }
    if let Some(permit) = &req.permit {
        let identity = tokio::time::timeout(Duration::from_secs(8), account(&mut session))
            .await
            .map_err(|_| "无法确认 Codex 账号")??;
        permit.spend(req, &identity, "")?;
    }
    session
        .send(json!({"id":4,"method":"turn/start","params":params}))
        .await?;
    collect_turn(&mut session.output, thread_id, req, window).await
}

async fn collect_turn(
    output: &mut (impl tokio::io::AsyncBufRead + Unpin),
    thread_id: &str,
    req: &Request,
    window: Option<&WebviewWindow>,
) -> Result<String> {
    let mut turn_id = None;
    let mut messages = HashMap::<String, Message>::new();
    let mut final_text = None;
    let mut direction_sent = false;
    let mut draft = DraftSignals::default();
    let mut progress = window.map(|win| agent_stream::Progress::new(win, req));
    let mut next_check = 0;
    let mut last_content = None::<(Instant, usize)>;
    let mut deadline = TurnDeadline::new(TokioInstant::now());
    loop {
        let (next, error) = deadline.next();
        if TokioInstant::now() >= next {
            return Err(error.into());
        }
        let value = timeout_at(next, Session::read(output))
            .await
            .map_err(|_| error)??;
        if let Some(method) = value["method"].as_str() {
            if !value["id"].is_null() {
                return Err("Codex 请求了未启用的操作".into());
            }
            let p = &value["params"];
            if p["threadId"] != thread_id {
                continue;
            }
            if (window.is_none() || req.permit.is_some()) && method == "model/rerouted" {
                return Err("Codex 切换了模型，已停止精修".into());
            }
            if method == "thread/tokenUsage/updated" {
                if let Some(permit) = &req.permit {
                    permit.usage(&p["tokenUsage"]["total"]);
                }
            }
            if method == "turn/started" && turn_id.is_none() {
                turn_id = p["turn"]["id"].as_str().map(str::to_owned);
                if let Some(window) = window.filter(|_| turn_id.is_some()) {
                    emit_stage(window, &req.id, "work.accepted");
                }
            }
            let Some(id) = turn_id.as_deref() else {
                continue;
            };
            if p["turnId"].as_str().or_else(|| p["turn"]["id"].as_str()) != Some(id) {
                continue;
            }
            if matches!(method, "item/started" | "item/completed") && blocked_item(&p["item"]) {
                return Err("创作过程中不允许执行工具，已停止".into());
            }
            match method {
                "item/started" => {
                    let item = &p["item"];
                    if let (Some("agentMessage"), Some(id)) =
                        (item["type"].as_str(), item["id"].as_str())
                    {
                        if messages.len() >= 16 {
                            return Err("Codex 同时输出的消息过多".into());
                        }
                        messages.insert(
                            id.to_owned(),
                            Message {
                                phase: item["phase"].as_str().map(str::to_owned),
                                ..Message::default()
                            },
                        );
                        next_check = 0;
                    }
                }
                "item/agentMessage/delta" => {
                    let Some(message) = p["itemId"].as_str().and_then(|id| messages.get_mut(id))
                    else {
                        continue;
                    };
                    let delta = p["delta"].as_str().unwrap_or_default();
                    if message.text.len() + delta.len() > MAX_RESPONSE {
                        return Err("模型回复过大".into());
                    }
                    message.text.push_str(delta);
                    deadline.received(delta, TokioInstant::now());
                    let (Some(window), Some(progress)) = (window, progress.as_mut()) else {
                        continue;
                    };
                    if message.phase.as_deref() == Some("commentary") {
                        if !direction_sent {
                            if let Some(text) = streamed_direction(&message.text) {
                                direction_sent = true;
                                send_direction(window, req, text);
                            }
                        }
                    } else {
                        progress.document(&message.text, false);
                        let mut reached_step = false;
                        if message.text.len() >= next_check {
                            draft.update(&message.text, |stage| {
                                reached_step = true;
                                emit_stage(window, &req.id, stage);
                            });
                            let length = message.text.len();
                            next_check = length
                                + if draft.started {
                                    (length / 4).clamp(256, 16384)
                                } else {
                                    32
                                };
                        }
                        if draft.started {
                            if reached_step {
                                last_content = Some((Instant::now(), message.text.len()));
                            } else if last_content.is_some_and(|(at, len)| {
                                message.text.len().saturating_sub(len) >= 256
                                    && at.elapsed() >= Duration::from_secs(8)
                            }) {
                                last_content = Some((Instant::now(), message.text.len()));
                                emit_stage(window, &req.id, "draft.content");
                            }
                        }
                        let prefix = message.text.trim_start();
                        let prefix = prefix
                            .strip_prefix("```json")
                            .unwrap_or(prefix)
                            .trim_start();
                        if prefix
                            .strip_prefix('{')
                            .is_some_and(|body| body.trim_start().starts_with("\"answer\""))
                        {
                            progress.update(&message.text);
                        }
                    }
                }
                "item/completed" if p["item"]["type"] == "agentMessage" => {
                    let item = &p["item"];
                    if let Some(id) = item["id"].as_str() {
                        messages.remove(id);
                    }
                    if let Some(text) = item["text"].as_str() {
                        // Private analysis never emits commentary, deltas, draft
                        // progress or an answer preview into the user's chat.
                        let (Some(window), Some(progress)) = (window, progress.as_mut()) else {
                            if item["phase"] == "final_answer" && !text.trim().is_empty() {
                                if text.len() > MAX_RESPONSE {
                                    return Err("模型回复过大".into());
                                }
                                final_text = Some(text.to_owned());
                            }
                            continue;
                        };
                        match item["phase"].as_str() {
                            Some("commentary") => {
                                emit_direction(window, req, text, &mut direction_sent)
                            }
                            Some("partial_answer") => {}
                            _ if !text.trim().is_empty() => {
                                if text.len() > MAX_RESPONSE {
                                    return Err("模型回复过大".into());
                                }
                                progress.document(text, true);
                                draft.update(text, |stage| emit_stage(window, &req.id, stage));
                                if !draft.started {
                                    progress.update(text);
                                }
                                final_text = Some(text.to_owned());
                            }
                            _ => {}
                        }
                    }
                }
                "turn/completed" => {
                    if p["turn"]["status"] != "completed" {
                        return Err("Codex 生成未完成，请检查登录状态、网络或模型配置".into());
                    }
                    return final_text.ok_or_else(|| "没有收到生成结果".into());
                }
                _ => {}
            }
        } else if value["id"] == 4 {
            turn_id = Some(
                value["result"]["turn"]["id"]
                    .as_str()
                    .ok_or("Codex 无法开始创作，请检查模型和账号")?
                    .to_owned(),
            );
        }
    }
}
