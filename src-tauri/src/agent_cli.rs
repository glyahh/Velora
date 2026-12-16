use super::{
    agent_stream, image_data, model_output, prompt, Provider, Request, Result, MAX_RESPONSE,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    env, io,
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{ChildStdin, Command},
};

const BUILTINS: [(&str, Provider); 6] = [
    ("codex", Provider::Codex),
    ("claude", Provider::Claude),
    ("antigravity", Provider::Antigravity),
    ("gemini", Provider::Gemini),
    ("opencode", Provider::Opencode),
    ("cursor", Provider::Cursor),
];

pub(super) struct Cli {
    executable: PathBuf,
    script: Option<PathBuf>,
}

impl Cli {
    pub(super) fn command(self, workdir: &Path) -> Command {
        let mut cmd = Command::new(self.executable);
        if let Some(script) = self.script {
            cmd.arg(script)
                .env_remove("NODE_OPTIONS")
                .env_remove("NODE_PATH");
        }
        cmd.current_dir(workdir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd
    }
}

pub(super) fn detect(commands: &HashMap<String, String>, codex_only: bool) -> Map<String, Value> {
    let mut result = Map::new();
    let dirs = path_dirs();
    for (id, provider) in BUILTINS {
        if codex_only && provider != Provider::Codex {
            continue;
        }
        let cli = find_cli(provider, commands.get(id).map(String::as_str), &dirs);
        result.insert(id.into(), json!({"available": cli.is_some()}));
    }
    if !commands.contains_key("codex") {
        if let Some((models, levels)) = codex_models() {
            result["codex"]["models"] = models;
            result["codex"]["efforts"] = levels;
        }
    }
    if codex_only {
        return result;
    }
    result.insert("custom".into(), json!({"available": false}));
    for (id, command) in commands {
        if id != "cloud" && id != "local" && BUILTINS.iter().all(|(key, _)| key != id) {
            let available = explicit_path(command, &dirs).is_some();
            result.insert(id.clone(), json!({"available": available}));
        }
    }
    result
}

fn codex_models() -> Option<(Value, Value)> {
    let root = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("USERPROFILE").map(|p| PathBuf::from(p).join(".codex")))?;
    if !root.is_absolute() {
        return None;
    }
    let path = root.join("models_cache.json");
    if std::fs::metadata(&path).ok()?.len() > 16 * 1024 * 1024 {
        return None;
    }
    let data: Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let mut models = Vec::new();
    let mut levels = Map::new();
    for entry in data["models"].as_array()? {
        let Some(slug) = entry["slug"].as_str() else {
            continue;
        };
        if entry["visibility"] != "list"
            || !slug.starts_with("gpt-")
            || slug.len() > 100
            || !slug
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
        {
            continue;
        }
        models.push(slug);
        if let Some(options) = entry["supported_reasoning_levels"].as_array() {
            let values = options
                .iter()
                .filter_map(|option| option["effort"].as_str())
                .collect::<Vec<_>>();
            levels.insert(slug.to_owned(), json!(values));
        }
    }
    (!models.is_empty()).then(|| (json!(models), Value::Object(levels)))
}

fn path_dirs() -> Vec<PathBuf> {
    env::var_os("PATH")
        .map(|path| {
            env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .collect()
        })
        .unwrap_or_default()
}

fn explicit_path(command: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    let command = command.trim();
    if command.len() > 1024
        || command.contains(['"', '|', '<', '>'])
        || command.chars().any(char::is_control)
    {
        return None;
    }
    let path = Path::new(command);
    let name = path.file_name()?.to_str()?.to_ascii_lowercase();
    if matches!(
        name.trim_end_matches(".exe"),
        "cmd"
            | "powershell"
            | "pwsh"
            | "wscript"
            | "cscript"
            | "mshta"
            | "bash"
            | "sh"
            | "wsl"
            | "python"
            | "node"
    ) {
        return None;
    }
    if path.is_absolute() {
        return (command.as_bytes().get(1) == Some(&b':')
            && !command[2..].contains(':')
            && name.ends_with(".exe")
            && path.is_file())
        .then(|| path.to_owned());
    }
    if !command
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        || !command
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || (command.contains('.') && !name.ends_with(".exe"))
    {
        return None;
    }
    let name = if name.ends_with(".exe") {
        name
    } else {
        format!("{name}.exe")
    };
    dirs.iter()
        .map(|dir| dir.join(&name))
        .find(|path| path.is_file())
}

fn codex_desktop_path() -> Option<PathBuf> {
    let packages = PathBuf::from(env::var_os("ProgramFiles")?).join("WindowsApps");
    let mut installs = std::fs::read_dir(packages)
        .ok()?
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("OpenAI.Codex_")
        })
        .map(|entry| entry.path().join("app/resources/codex.exe"))
        .filter(|path| path.is_file())
        .collect::<Vec<_>>();
    installs.sort();
    installs.pop()
}

pub(super) fn resolve(provider: Provider, override_command: Option<&str>) -> Option<Cli> {
    find_cli(provider, override_command, &path_dirs())
}

fn find_cli(provider: Provider, override_command: Option<&str>, dirs: &[PathBuf]) -> Option<Cli> {
    if let Some(value) = override_command
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let default_name = BUILTINS
            .iter()
            .find(|(_, item)| *item == provider)
            .map(|(name, _)| *name);
        if default_name != Some(value) {
            return explicit_path(value, dirs).map(|executable| Cli {
                executable,
                script: None,
            });
        }
    }
    let locations: &[&str] = match provider {
        Provider::Codex => &[
            "codex.exe",
            "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe",
            "node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe",
        ],
        Provider::Claude => &[
            "claude.exe",
            "node_modules/@anthropic-ai/claude-code/bin/claude.exe",
        ],
        Provider::Antigravity => &["agy.exe"],
        Provider::Gemini => &["gemini.exe", "node_modules/@google/gemini-cli/bundle/gemini.js"],
        Provider::Opencode => &[
            "opencode.exe",
            "node_modules/opencode-ai/node_modules/opencode-windows-x64/bin/opencode.exe",
            "node_modules/opencode-ai/node_modules/opencode-windows-x64-baseline/bin/opencode.exe",
            "node_modules/opencode-windows-x64/bin/opencode.exe",
        ],
        Provider::Cursor => &["cursor-agent.exe"],
        _ => return None,
    };
    for dir in dirs {
        for location in locations {
            let path = dir.join(location);
            if !path.is_file() {
                continue;
            }
            if location.ends_with(".js") {
                if let Some(executable) = std::iter::once(dir)
                    .chain(dirs.iter())
                    .map(|dir| dir.join("node.exe"))
                    .find(|path| path.is_file())
                {
                    return Some(Cli {
                        executable,
                        script: Some(path),
                    });
                }
            } else {
                return Some(Cli {
                    executable: path,
                    script: None,
                });
            }
        }
    }
    if provider == Provider::Codex {
        return codex_desktop_path().map(|executable| Cli {
            executable,
            script: None,
        });
    }
    if provider == Provider::Antigravity {
        let executable = PathBuf::from(env::var_os("LOCALAPPDATA")?).join("agy/bin/agy.exe");
        return executable.is_file().then_some(Cli {
            executable,
            script: None,
        });
    }
    None
}

pub(super) async fn write_prompt(mut input: ChildStdin, brief: &str) -> io::Result<()> {
    input.write_all(brief.as_bytes()).await?;
    input.shutdown().await
}

pub(super) fn frame_paths(workdir: &Path, images: &[String]) -> Result<Vec<PathBuf>> {
    images
        .iter()
        .enumerate()
        .map(|(index, image)| {
            let data = image_data(image)?;
            let ext = if image.starts_with("data:image/jpeg") {
                "jpg"
            } else if image.starts_with("data:image/webp") {
                "webp"
            } else {
                "png"
            };
            let path = workdir.join(format!("frame-{index}.{ext}"));
            let bytes = STANDARD.decode(data).map_err(|_| "参考图损坏")?;
            std::fs::write(&path, bytes).map_err(|_| "参考图写入失败")?;
            Ok(path)
        })
        .collect()
}

pub(super) async fn run(
    req: &Request,
    window: &tauri::WebviewWindow,
    split: Option<&super::extraction::Extraction>,
) -> Result<String> {
    let name = match req.provider {
        Provider::Claude => "Claude Code",
        Provider::Gemini => "Gemini CLI",
        Provider::Opencode => "OpenCode",
        Provider::Cursor => "Cursor Agent",
        Provider::Custom => "自定义 CLI",
        _ => return Err("Agent 来源无效".into()),
    };
    if !matches!(req.provider, Provider::Claude | Provider::Gemini) && !req.images.is_empty() {
        return Err(format!("{name} 当前仅接收文本，请移除参考图或切换 Agent"));
    }
    let cli = resolve(req.provider, req.command.as_deref())
        .ok_or_else(|| format!("找不到 {name}，请检查安装或命令路径"))?;
    let dir = tempfile::tempdir().map_err(|_| "无法建立任务目录")?;
    let mut cmd = cli.command(dir.path());
    let mut brief = split.map_or_else(|| prompt(req), |task| task.prompt(req));
    match req.provider {
        Provider::Claude => {
            cmd.args([
                "--print",
                "--output-format",
                "stream-json",
                "--include-partial-messages",
                "--verbose",
                "--tools",
                "",
                "--strict-mcp-config",
                "--safe-mode",
                "--no-session-persistence",
                "--no-chrome",
                "--disable-slash-commands",
            ]);
            if env::var_os("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC").is_none() {
                cmd.env("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
            }
            if env::var_os("API_TIMEOUT_MS").is_none() {
                cmd.env("API_TIMEOUT_MS", "60000");
            }
            if let Some(effort) = req.effort {
                cmd.env("CLAUDE_CODE_EFFORT_LEVEL", effort.as_str())
                    .arg("--effort")
                    .arg(effort.as_str());
            }
            if !req.images.is_empty() {
                cmd.args(["--input-format", "stream-json"]);
                brief = claude_frames(&brief, &req.images)?;
            }
        }
        Provider::Gemini => {
            if env::var_os("GEMINI_CLI_TRUST_WORKSPACE").is_none() {
                cmd.env("GEMINI_CLI_TRUST_WORKSPACE", "true");
            }
            if let Some(effort) = req.effort {
                let level = effort.as_str().to_uppercase();
                let mut targets = vec![req.model.as_str()];
                if req.model == "gemini-3.1-pro-preview" {
                    targets.push("gemini-3.1-pro-preview-customtools");
                }
                let overrides = targets.iter().map(|model| json!({
                    "match":{"model":model,"isChatModel":true},
                    "modelConfig":{"generateContentConfig":{"thinkingConfig":{"thinkingLevel":level}}}
                })).collect::<Vec<_>>();
                let config = dir.path().join(".gemini");
                std::fs::create_dir(&config)
                    .and_then(|()| {
                        std::fs::write(
                            config.join("settings.json"),
                            json!({"modelConfigs":{"customOverrides":overrides}}).to_string(),
                        )
                    })
                    .map_err(|_| "无法设置 Gemini 思考强度")?;
            }
            // Only our generated filenames should be interpreted as Gemini @ references.
            std::fs::write(dir.path().join("studio-task.txt"), &brief)
                .map_err(|_| "无法准备 Gemini 任务")?;
            brief = "按以下任务文件中指定的格式回答。\n@studio-task.txt".into();
            for path in frame_paths(dir.path(), &req.images)? {
                let file = path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .ok_or("参考图名称无效")?;
                brief.push_str(&format!("\n@{file}"));
            }
            let policy = dir.path().join("studio.toml");
            std::fs::write(
                &policy,
                "[[rule]]\ntoolName = \"*\"\ndecision = \"deny\"\npriority = 999\n",
            )
            .map_err(|_| "无法准备 Gemini 任务")?;
            cmd.args([
                "--output-format",
                "stream-json",
                "--approval-mode",
                "plan",
                "--extensions",
                "none",
                "--admin-policy",
            ])
            .arg(policy);
        }
        Provider::Opencode => {
            cmd.args(["run", "--format", "json", "--title", "Studio"])
                .env_remove("OPENCODE_AUTO_SHARE")
                .env("OPENCODE_DISABLE_PROJECT_CONFIG", "1")
                .env(
                    "OPENCODE_CONFIG_CONTENT",
                    r#"{"permission":{"*":"deny"},"share":"disabled","plugin":[]}"#,
                );
            if let Some(effort) = req.effort {
                cmd.arg("--variant").arg(effort.as_str());
            }
        }
        Provider::Cursor => {
            cmd.args(["--print", "--mode", "ask", "--output-format", "json"]);
        }
        Provider::Custom => {
            cmd.env_clear();
            for key in [
                "PATH",
                "SystemRoot",
                "WINDIR",
                "TEMP",
                "TMP",
                "USERPROFILE",
                "APPDATA",
                "LOCALAPPDATA",
            ] {
                if let Some(value) = env::var_os(key) {
                    cmd.env(key, value);
                }
            }
            if let Some(effort) = req.effort {
                cmd.arg("--effort").arg(effort.as_str());
            }
        }
        _ => unreachable!(),
    }
    if !req.model.trim().is_empty() {
        cmd.arg("--model").arg(req.model.trim());
    }
    if req.provider == Provider::Cursor {
        if brief.encode_utf16().count() > 12000 || brief.contains('\0') {
            return Err("Cursor Agent 的命令行输入过长或包含无效字符，请缩短输入".into());
        }
        cmd.arg("--").arg(std::mem::take(&mut brief));
    }
    cmd.stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|_| format!("无法启动 {name}"))?;
    let stderr = child.stderr.take().ok_or("无法读取工具状态")?;
    let input = child.stdin.take().ok_or("无法发送任务")?;
    let output = child.stdout.take().ok_or("无法读取生成结果")?;
    let read = async {
        if matches!(req.provider, Provider::Claude | Provider::Gemini) {
            let mut progress = agent_stream::Progress::new(window, req);
            return agent_stream::read(output, req.provider, |text| progress.update(text)).await;
        }
        let mut bytes = Vec::new();
        output
            .take((MAX_RESPONSE * 2 + 1) as u64)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| format!("{name} 回复中断"))?;
        if bytes.len() > MAX_RESPONSE * 2 {
            return Err("模型回复过大".into());
        }
        String::from_utf8(bytes).map_err(|_| "模型返回格式无效".into())
    };
    let mut diagnostics = Vec::new();
    let drain = async {
        let mut stream = stderr.take(32 * 1024);
        stream.read_to_end(&mut diagnostics).await?;
        tokio::io::copy(&mut stream.into_inner(), &mut tokio::io::sink()).await
    };
    let (sent, read, _) = tokio::join!(write_prompt(input, &brief), read, drain);
    let status = child.wait().await.map_err(|_| format!("{name} 中断"))?;
    let failed = || format!("{name} 生成失败，请检查登录状态、版本和模型配置");
    if !status.success() {
        let error = String::from_utf8_lossy(&diagnostics);
        if req.provider == Provider::Gemini
            && error.contains("no longer supported for Gemini Code Assist")
        {
            return Err("Google 已停用个人账号的 Gemini CLI 登录。请在 Gemini CLI 配置可用的 API 或企业账号。".into());
        }
        if req.provider == Provider::Claude && error.contains("Not logged in") {
            return Err("Claude Code 未登录，请在本机完成登录后重试".into());
        }
        if req.provider == Provider::Claude && error.contains("timeout") {
            return Err("Claude Code 请求超时，请检查连接后重试".into());
        }
        if let Err(message) = read {
            return Err(message);
        }
        return Err(failed());
    }
    sent.map_err(|_| format!("{name} 无法接收任务"))?;
    let answer = read?;
    if matches!(req.provider, Provider::Claude | Provider::Gemini) {
        return Ok(answer);
    }
    if req.provider == Provider::Custom {
        return model_output(&answer);
    }
    if req.provider == Provider::Opencode {
        let mut result = String::new();
        for value in answer
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        {
            match value["type"].as_str() {
                Some("text") => {
                    if let Some(text) = value["part"]["text"].as_str() {
                        result.push_str(text);
                    }
                }
                Some("error") => return Err(failed()),
                _ => (),
            }
        }
        return model_output(&result);
    }
    let value: Value = serde_json::from_str(&answer).map_err(|_| "模型返回格式无效")?;
    if value["is_error"] == true || !value["error"].is_null() {
        return Err(failed());
    }
    model_output(value["result"].as_str().ok_or("模型没有返回组件代码")?)
}

fn claude_frames(brief: &str, images: &[String]) -> Result<String> {
    let mut content = vec![json!({"type": "text", "text": brief})];
    let mut input_len = brief.len();
    for image in images {
        let data = image_data(image)?;
        input_len += data.len();
        if input_len > 9 * 1024 * 1024 {
            return Err("Claude Code 参考图过大，请减少图片或改用较小的图片".into());
        }
        let media_type = image[5..].split_once(';').ok_or("图片数据无效")?.0;
        content.push(
            json!({"type":"image","source":{"type":"base64","media_type":media_type,"data":data}}),
        );
    }
    let value = json!({"type":"user","message":{"role":"user","content":content},"parent_tool_use_id":null,"session_id":""});
    Ok(format!("{value}\n"))
}
