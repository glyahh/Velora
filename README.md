<p align="center"><img src="media/hero.png" width="100%" alt="Personal Design Studio"></p>

<p align="center"><a href="https://github.com/glyahh/personal-design-studio/releases/download/v0.3.20/Personal-Design-Studio-0.3.20-Windows-x64-setup.exe"><img src="media/download.png" alt="下载 Windows 版 0.3.20" width="246" height="46" align="middle"></a></p>

<p align="center"><a href="https://github.com/glyahh/personal-design-studio/releases/tag/v0.3.20">更新说明</a>　·　<a href="https://github.com/glyahh/personal-design-studio/releases">历史版本</a></p>

## 画廊

几何图形、交互动效与界面组件，收藏在同一个画廊里。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="media/gallery.png">
  <img src="media/gallery.gif" width="100%" alt="画廊示例：旋转的花瓣、交织的轨道、波纹和同心圆">
</picture>

## 云端同步

素材保存在本机。开启同步后，换台电脑也能接着用。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="media/sync.png">
  <img src="media/sync.gif" width="100%" alt="像素山景从电脑传至云端，支持 OneDrive、Notion、GitHub 和自定义文件夹">
</picture>

## Agent 微调

从一句想法开始，或把画廊里的作品加入参考。点选画布上的细节，一次提交多处修改，随时切回原稿。

> “让花瓣转慢一点，圆心换成瑞典红。”

---

<details>
<summary><strong>支持的素材类型</strong></summary>

画廊可以收录 HTML、文件夹和 ZIP，也可以保存图片和参考链接。上方是演示作品，首次安装时个人素材库为空。公开源码默认使用程序绘制的背景，启动和看图无需联网。

本地构建可在 `src/components/studio/portal/` 放入自己的 `sky.jpg`、`ocean.jpg` 和 `landers-peak.webp`。这些文件仅供本地使用，会嵌入生成的安装包。发布前请从干净的公开分支重新构建。详见[第三方声明](src-tauri/THIRD_PARTY_NOTICES.md)。

- **预览与复用**　按 `Ctrl+K` 搜索素材，悬停即可离线预览。点「试用」体验交互，点「复制」获取代码。样式集合里的每一款都能单独复制。
- **本地编辑**　色相、饱和度、亮度和 HTML 都可以在本机修改。
- **创作与预览**　从「＋」添加画廊素材、链接或文件，发送前可以移除。专注预览隐藏工具和标注，按 Esc 返回。
- **Studio Agent**　可配置 API 地址、密钥和模型。首次使用时可以通过画面对比选择风格偏好，也可以跳过。
- **自然语言微调**　选择工具、模型和可用的思考档位。支持 Codex、Claude Code、Gemini · ACP、Gemini CLI、OpenCode、Cursor CLI、Ollama、OpenAI API 和自定义命令行工具。实际可用的模型和档位取决于工具与账号。
- **画布标注**　点选位置，写下要求，勾选保存。可以连续标注多处，一次发送。使用 Codex 时，也可以直接提问，回答保留在对话里。
- **发送与保存**　按 Enter 直接发送，Shift+Enter 换行。当前稿代码、要求、标注和选用的参考资料会交给所选工具处理。使用远程模型前请确认内容适合发送。满意后另存入库。

</details>

<details>
<summary><strong>四种同步方式</strong></summary>

同步默认关闭。首次连接或切换目标时，可以先核对上传、取回和冲突数量。确认后，应用会将素材包、源码和封面同步到选定的位置。

- **OneDrive**　使用 Microsoft 账号连接。需要 Microsoft Entra 桌面应用的客户端 ID，已配置时可留空。
- **Notion**　将目标页面共享给内部集成，填写页面链接或 ID。可使用本机集成或手动填写集成密钥。
- **GitHub**　填写私有素材仓库的 `所有者/仓库名` 和个人访问令牌。建议只授予该仓库的 Contents 读写权限。
- **自定义文件夹**　选择一个父目录，应用会在其中创建 `Personal Design Studio` 子目录。跨设备传输由网盘或文件同步工具负责。

</details>

<details>
<summary><strong>安装与升级</strong></summary>

适用于 Windows 10 / 11 x64，需要 Microsoft Edge WebView2 Runtime。

**保留原有素材**

升级前请关闭客户端，备份以下内容，再运行安装包并选择原安装目录。

- 素材库　`%LOCALAPPDATA%\com.personal-design-studio.desktop\library`
- 安装目录中已有的 `studio-config.json` 和 `studio-names.json`

曾用 GitHub 设备授权的用户需要改用个人访问令牌重新连接。旧版「从 Notion 导入」入口已移除，Notion 同步仍可用。

**校验安装包**

把[安装包](https://github.com/glyahh/personal-design-studio/releases/download/v0.3.20/Personal-Design-Studio-0.3.20-Windows-x64-setup.exe)和[校验文件](https://github.com/glyahh/personal-design-studio/releases/download/v0.3.20/Personal-Design-Studio-0.3.20-Windows-x64-setup.exe.sha256)下载到同一目录，在该目录打开 PowerShell 并运行下列命令。返回 `True` 表示文件与发布版本一致。

```powershell
$file = 'Personal-Design-Studio-0.3.20-Windows-x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected
```

**从源码构建**

准备 Node.js 24.13.0、pnpm 10.28.0、Rust MSVC 工具链、Visual Studio C++ 生成工具和 Windows SDK。在源码根目录执行以下命令。

```powershell
pnpm install --frozen-lockfile
pnpm tauri dev
```

如需生成 Windows x64 安装包，另行执行打包命令。

```powershell
pnpm tauri build --target x86_64-pc-windows-msvc --bundles nsis -- --locked
```

默认输出目录为 `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis`。

[MIT 许可](LICENSE)　·　[反馈问题](https://github.com/glyahh/personal-design-studio/issues)

</details>

<p align="center"><picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="media/wave.png">
  <img src="media/wave.gif" width="100%" alt="">
</picture></p>
