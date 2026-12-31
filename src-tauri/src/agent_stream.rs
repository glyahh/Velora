use super::{emit_stage, Provider, Request, Result, MAX_RESPONSE};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{Emitter, WebviewWindow};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader};

fn answer_prefix(raw: &str) -> Option<String> {
    let raw = raw.trim_start();
    let raw = raw
        .strip_prefix("\x60\x60\x60json")
        .unwrap_or(raw)
        .trim_start();
    let value = raw
        .strip_prefix('{')?
        .trim_start()
        .strip_prefix("\"answer\"")?
        .trim_start()
        .strip_prefix(':')?
        .trim_start();
    let open = value.strip_prefix('"')?;
    if let Ok(answer) = serde_json::from_str::<Value>(raw) {
        return answer.get("answer")?.as_str().map(str::to_owned);
    }
    serde_json::from_str(&format!("\"{open}\"")).ok()
}

#[path = "draft_progress.rs"]
mod draft_progress;
pub(super) struct Progress<'a> {
    draft: draft_progress::Tracker,
    checked: usize,
    last_report: Option<Instant>,
    window: &'a WebviewWindow,
    request: &'a Request,
    receiving: bool,
    last: Option<Instant>,
}

impl<'a> Progress<'a> {
    pub(super) fn new(window: &'a WebviewWindow, request: &'a Request) -> Self {
        Self {
            window,
            request,
            draft: Default::default(),
            checked: 0,
            last_report: None,
            receiving: false,
            last: None,
        }
    }

    pub(super) fn document(&mut self, text: &str, final_chunk: bool) {
        if !final_chunk && text.len() < self.checked + 64 {
            return;
        }
        self.checked = text.len();
        if let Some((chars, facts)) = self.draft.observe(text) {
            if facts.is_empty()
                && !final_chunk
                && self
                    .last_report
                    .is_some_and(|at| at.elapsed() < Duration::from_millis(650))
            {
                return;
            }
            self.last_report = Some(Instant::now());
            let _ = self.window.emit(
                "studio-generation",
                json!({"id":self.request.id,"stage":"draft.detail","chars":chars,"facts":facts}),
            );
        }
    }

    pub(super) fn update(&mut self, text: &str) {
        if self.request.provider != Provider::Codex {
            self.document(text, false);
        }
        if text.is_empty() {
            return;
        }
        if !self.receiving {
            self.receiving = true;
            emit_stage(self.window, &self.request.id, "output.started");
        }
        if (self.request.source.is_empty() && self.request.provider != Provider::Native)
            || text.len() > 16 * 1024
            || self
                .last
                .is_some_and(|at| at.elapsed() < Duration::from_millis(100))
        {
            return;
        }
        if let Some(answer) = answer_prefix(text).filter(|s| !s.trim().is_empty()) {
            self.last = Some(Instant::now());
            let _ = self.window.emit(
                "studio-generation",
                json!({"id":self.request.id,"stage":"answer.preview","answer":answer}),
            );
        }
    }
}

#[derive(Default)]
struct Transcript {
    text: String,
    terminal: Option<String>,
    failure: Option<String>,
}

impl Transcript {
    fn accept(&mut self, provider: Provider, msg: &Value) -> Result<bool> {
        let kind = msg["type"].as_str();
        let delta = match provider {
            Provider::Claude => {
                if !msg["parent_tool_use_id"].is_null() {
                    return Ok(false);
                }
                match kind {
                    Some("stream_event") if msg["event"]["delta"]["type"] == "text_delta" => {
                        msg["event"]["delta"]["text"].as_str()
                    }
                    Some("result") | None
                        if msg.get("result").is_some() || kind == Some("result") =>
                    {
                        if msg["is_error"] == true || !msg["error"].is_null() {
                            let error = msg["result"].as_str().unwrap_or_default();
                            self.failure = Some(
                                if error.contains("Not logged in") {
                                    "Claude Code 未登录，请在本机完成登录后重试"
                                } else if error.contains("timeout") || error.contains("timed out") {
                                    "Claude Code 请求超时，请检查连接后重试"
                                } else {
                                    "Claude Code 生成失败，请检查登录状态或额度"
                                }
                                .into(),
                            );
                        } else {
                            self.terminal = msg["result"].as_str().map(str::to_owned);
                        }
                        None
                    }
                    _ => None,
                }
            }
            Provider::Gemini => match kind {
                Some("message") if msg["role"] == "assistant" => msg["content"].as_str(),
                Some("result") if msg["status"] == "success" => {
                    self.terminal = Some(std::mem::take(&mut self.text));
                    None
                }
                Some("error") if msg["severity"] == "warning" => None,
                Some("result" | "error") => {
                    self.failure = Some("Gemini CLI 生成未完成，请检查模型和账号".into());
                    None
                }
                None if msg["response"].is_string() && msg["error"].is_null() => {
                    self.terminal = msg["response"].as_str().map(str::to_owned);
                    None
                }
                _ => None,
            },
            _ => unreachable!(),
        };
        if let Some(part) = delta {
            if self.text.len() + part.len() > MAX_RESPONSE {
                return Err("模型回复过大".into());
            }
            self.text.push_str(part);
            return Ok(true);
        }
        Ok(false)
    }

    fn finish(self) -> Result<String> {
        if let Some(message) = self.failure {
            return Err(message);
        }
        self.terminal
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| "模型回复中断，原稿已保留".into())
    }
}

pub(super) async fn read(
    output: impl AsyncRead + Unpin,
    provider: Provider,
    mut on_text: impl FnMut(&str),
) -> Result<String> {
    let mut reader = BufReader::new(output);
    let mut line = Vec::new();
    let mut result = Transcript::default();
    loop {
        line.clear();
        let n = (&mut reader)
            .take((2 * MAX_RESPONSE + 1) as u64)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| "模型回复中断")?;
        if n == 0 {
            break;
        }
        if n > 2 * MAX_RESPONSE {
            return Err("模型回复过大".into());
        }
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        let event = serde_json::from_slice::<Value>(&line).map_err(|_| "模型返回格式无效")?;
        if result.accept(provider, &event)? {
            on_text(&result.text)
        }
    }
    result.finish()
}
