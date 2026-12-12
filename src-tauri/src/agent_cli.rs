use super::{image_data, model_output, prompt, Provider, Request, Result, MAX_RESPONSE};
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

const BUILTINS: [(&str, Provider); 5] = [
    ("codex", Provider::Codex),
    ("claude", Provider::Claude),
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

pub(super) fn detect(commands: &HashMap<String, String>) -> Map<String, Value> {
    let mut result = Map::new();
    let dirs = path_dirs();
    for (id, provider) in BUILTINS {
        let cli = find_cli(provider, commands.get(id).map(String::as_str), &dirs);
        result.insert(id.into(), json!({"available": cli.is_some()}));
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

pub(super) async fn run(req: &Request) -> Result<String> {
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
    let mut brief = prompt(req);
    match req.provider {
        Provider::Claude => {
            cmd.args([
                "--print",
                "--output-format",
                if req.images.is_empty() {
                    "json"
                } else {
                    "stream-json"
                },
                "--tools",
                "",
                "--strict-mcp-config",
                "--setting-sources",
                "",
                "--no-session-persistence",
                "--no-chrome",
                "--disable-slash-commands",
            ]);
            if let Some(effort) = req.effort {
                cmd.arg("--effort").arg(effort.as_str());
            }
            if !req.images.is_empty() {
                cmd.args(["--input-format", "stream-json", "--verbose"]);
                brief = claude_frames(&brief, &req.images)?;
            }
        }
        Provider::Gemini => {
            // Only our generated filenames should be interpreted as Gemini @ references.
            std::fs::write(dir.path().join("studio-task.txt"), &brief)
                .map_err(|_| "无法准备 Gemini 任务")?;
            brief = "按以下任务文件的要求生成 HTML。\n@studio-task.txt".into();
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
                "json",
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
    let mut child = cmd.spawn().map_err(|_| format!("无法启动 {name}"))?;
    let input = child.stdin.take().ok_or("无法发送任务")?;
    let output = child.stdout.take().ok_or("无法读取生成结果")?;
    let mut bytes = Vec::new();
    let read = async {
        output
            .take((MAX_RESPONSE * 2 + 1) as u64)
            .read_to_end(&mut bytes)
            .await
    };
    let (sent, read) = tokio::join!(write_prompt(input, &brief), read);
    if bytes.len() > MAX_RESPONSE * 2 {
        return Err("模型回复过大".into());
    }
    let status = child.wait().await.map_err(|_| format!("{name} 中断"))?;
    let failed = || format!("{name} 生成失败，请检查登录状态、版本和模型配置");
    if !status.success() {
        return Err(failed());
    }
    sent.map_err(|_| format!("{name} 无法接收任务"))?;
    read.map_err(|_| format!("{name} 回复中断"))?;
    let answer = String::from_utf8(bytes).map_err(|_| "模型返回格式无效")?;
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
    let value: Value = if req.provider == Provider::Claude && !req.images.is_empty() {
        answer
            .lines()
            .rev()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .find(|event| event["type"] == "result")
            .ok_or("Claude Code 未返回最终结果")?
    } else {
        serde_json::from_str(&answer).map_err(|_| "模型返回格式无效")?
    };
    if value["is_error"] == true || !value["error"].is_null() {
        return Err(failed());
    }
    let key = if req.provider == Provider::Gemini {
        "response"
    } else {
        "result"
    };
    model_output(value[key].as_str().ok_or("模型没有返回组件代码")?)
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
