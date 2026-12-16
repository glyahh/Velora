use super::{agent_cli, agent_stream, image_data, prompt, Request, Result, MAX_RESPONSE};
use serde_json::{json, Value};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStdin, ChildStdout},
};

struct Session<'a> {
    progress: agent_stream::Progress<'a>,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    text: String,
    session_id: String,
    extracting: bool,
}

impl Session<'_> {
    async fn send(&mut self, message: Value) -> Result<()> {
        let mut raw = message.to_string().into_bytes();
        raw.push(b'\n');
        self.input
            .write_all(&raw)
            .await
            .map_err(|_| "Antigravity 通信中断".into())
    }

    async fn call(&mut self, id: u32, method: &str, params: Value) -> Result<Value> {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        let mut line = Vec::new();
        loop {
            line.clear();
            (&mut self.output)
                .take((MAX_RESPONSE + 1) as u64)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| "Antigravity 回复中断")?;
            if line.is_empty() {
                return Err("Antigravity 已退出，请检查本机登录和版本".into());
            }
            if line.len() > MAX_RESPONSE {
                return Err("Antigravity 回复过大".into());
            }
            let message: Value =
                serde_json::from_slice(&line).map_err(|_| "Antigravity 返回格式无效")?;
            if let Some(event) = message["method"].as_str() {
                if !message["id"].is_null() {
                    let request_id = &message["id"];
                    let answer = if event == "session/request_permission" {
                        json!({"jsonrpc":"2.0","id":request_id,"result":{"outcome":{"outcome":"cancelled"}}})
                    } else {
                        json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32601,"message":"Unsupported"}})
                    };
                    self.send(answer).await?;
                } else if event == "session/update"
                    && method == "session/prompt"
                    && message["params"]["sessionId"] == self.session_id
                {
                    let update = &message["params"]["update"];
                    if self.extracting && update["sessionUpdate"] == "tool_call" {
                        return Err("拆分时禁止调用工具，已停止".into());
                    }
                    if update["sessionUpdate"] == "agent_message_chunk" {
                        let text = update["content"]["text"].as_str().unwrap_or_default();
                        if self.text.len() + text.len() > MAX_RESPONSE {
                            return Err("模型回复过大".into());
                        }
                        self.text.push_str(text);
                        self.progress.update(&self.text);
                    }
                }
                continue;
            }
            if message["id"] != id {
                continue;
            }
            if !message["error"].is_null() {
                return Err(match method {
                    "session/new" => "Antigravity 无法创建会话，请在官方 agy 中检查登录与账号资格",
                    "session/set_model" | "session/set_config_option" => {
                        "Antigravity 不支持当前模型或思考强度"
                    }
                    _ => "Antigravity 请求失败，请核对账号资格、网络或额度",
                }
                .into());
            }
            return Ok(message["result"].clone());
        }
    }
}

pub(super) async fn run(
    req: &Request,
    window: &tauri::WebviewWindow,
    split: Option<&super::extraction::Extraction>,
) -> Result<String> {
    let cli = agent_cli::resolve(req.provider, req.command.as_deref())
        .ok_or("找不到 Antigravity CLI，请检查 agy 路径")?;
    let dir = tempfile::tempdir().map_err(|_| "无法建立临时目录")?;
    let mut child = cli
        .command(dir.path())
        .args(["acp", "--sandbox", "--include-default-customizations=false"])
        .spawn()
        .map_err(|_| "无法启动 Antigravity ACP")?;
    let mut client = Session {
        progress: agent_stream::Progress::new(window, req),
        input: child.stdin.take().ok_or("无法写入任务")?,
        output: BufReader::new(child.stdout.take().ok_or("无法读取回复")?),
        text: String::new(),
        session_id: String::new(),
        extracting: split.is_some(),
    };
    let info = client
        .call(
            1,
            "initialize",
            json!({"protocolVersion":1,"clientCapabilities":{},
        "clientInfo":{"name":"personal-design-studio","version":env!("CARGO_PKG_VERSION")}}),
        )
        .await?;
    if !req.images.is_empty() && info["agentCapabilities"]["promptCapabilities"]["image"] != true {
        return Err("当前 Antigravity 不支持参考图".into());
    }
    let session = client
        .call(2, "session/new", json!({"cwd":dir.path(),"mcpServers":[]}))
        .await?;
    let sid = session["sessionId"]
        .as_str()
        .ok_or("Antigravity 未返回会话")?;
    client.session_id = sid.to_owned();
    if let Some(level) = req.effort {
        let model = format!("{}-{}", req.model, level.as_str());
        if !session["models"]["availableModels"]
            .as_array()
            .is_some_and(|a| a.iter().any(|m| m["modelId"] == model))
        {
            return Err("当前账号没有该模型或思考档位".into());
        }
        client
            .call(
                3,
                "session/set_model",
                json!({"sessionId":sid,"modelId":model}),
            )
            .await?;
    } else if !req.model.is_empty() {
        client
            .call(
                3,
                "session/set_config_option",
                json!({"sessionId":sid,"configId":"model","value":req.model}),
            )
            .await?;
    }
    let mut parts =
        vec![json!({"type":"text","text":split.map_or_else(||prompt(req),|task|task.prompt(req))})];
    for image in &req.images {
        let data = image_data(image)?;
        let mime = image[5..].split(';').next().ok_or("参考图无效")?;
        parts.push(json!({"type":"image","data":data,"mimeType":mime}));
    }
    let end = client
        .call(4, "session/prompt", json!({"sessionId":sid,"prompt":parts}))
        .await?;
    drop(client.input);
    tauri::async_runtime::spawn(async move {
        if tokio::time::timeout(Duration::from_secs(2), child.wait())
            .await
            .is_err()
        {
            let _ = child.kill().await;
        }
        drop(dir);
    });
    if end["stopReason"] != "end_turn" {
        return Err("Antigravity 未完成生成".into());
    }
    Ok(client.text)
}
