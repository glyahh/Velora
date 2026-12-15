<a name="top"></a>
<p align="center"><a href="README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong> &nbsp;·&nbsp; <a href="README.ja.md">日本語</a> &nbsp;·&nbsp; <a href="README.ko.md">한국어</a></p>

<p align="center"><img src="media/cover.png" width="100%" alt="Velora"></p>

<p align="center"><a href="https://github.com/glyahh/personal-design-studio/releases/download/v1.0.0/Velora-1.0.0-Windows-x64-setup.exe"><img src="media/windows-zh.svg" width="264" alt="下载 Windows 版 1.0.0"></a></p>

<p align="center"><sub>Velora 是一款为 Windows 设计的本地素材库。收集界面灵感，离线试用交互，再和 Agent 一起打磨细节。</sub></p>

<p align="center"><sub><a href="https://github.com/glyahh/personal-design-studio/releases/tag/v1.0.0">更新说明</a>　 · 　<a href="https://github.com/glyahh/personal-design-studio/releases">历史版本</a></sub></p>

<p align="center"><a href="#gallery"><picture><source media="(prefers-color-scheme: dark)" srcset="media/tab0-gold.svg"><img src="media/tab0.svg" width="31%" alt="画廊"></picture></a> <a href="#sync"><picture><source media="(prefers-color-scheme: dark)" srcset="media/tab1-gold.svg"><img src="media/tab1.svg" width="31%" alt="云端同步"></picture></a> <a href="#agent"><picture><source media="(prefers-color-scheme: dark)" srcset="media/tab2-gold.svg"><img src="media/tab2.svg" width="31%" alt="Agent 微调"></picture></a></p>

<a name="gallery"></a>
<details open>
<summary><strong>Ⅰ　画廊</strong></summary>

<p>把名称、标签、技术栈或网站域名组合起来搜索。选中多件素材，就能一起收藏或分类。</p>

<p align="center"><img width="100%" src="media/gallery.png" alt="蓝色丝绒前的五幅画，中央是夕阳下的山谷"></p>

<p>鼠标移到作品上，就能试用按钮、卡片等交互组件。找到合适的效果，可以直接复制代码，用在下一个项目里。</p>

</details>

<a name="sync"></a>
<details open>
<summary><strong>Ⅱ　云端同步</strong></summary>

<p>在台式机上收藏的组件，换到笔记本也能接着用。Velora 会把作品和对应的封面、源码一起同步。</p>

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="media/sky-chart.png"><img src="media/sky-chart.gif" width="100%" alt="两端的山和海之间，金色星点沿轨道往返"></picture></p>

<p>素材默认保存在本机。开启同步后，你可以把素材库存到 OneDrive、Notion、私有 GitHub 仓库或自选文件夹。</p>

<p>给图片换封面时，原图仍保存在本机。同步传输封面，原图请用本机备份迁移。</p>

</details>

<a name="agent"></a>
<details open>
<summary><strong>Ⅲ　Agent 微调</strong></summary>

<p>从画廊选一件作品作参考，在画布上标出想改的细节。Agent 能按多处标注一次改稿。</p>

<blockquote>保留花瓣的轮廓，把红色调深一点。等花完全展开，再沿着最外层的花瓣描一道金边。</blockquote>

<p align="center"><img src="media/agent.png" width="100%" alt="改稿示意，同一朵郁金香的线稿、水彩稿和描金稿"></p>

<p>各版草稿都能回看和比较。即使已经改到第五稿，也能把第二稿单独存进画廊，不影响手上的版本。</p>

</details>

<hr>

<a name="install"></a>
<details>
<summary><strong>Ⅳ　安装与升级</strong></summary>

<img align="right" src="media/key.svg" width="16%" alt="">

<p><strong>Windows 10 / 11 x64</strong><br>运行应用需要 Microsoft Edge WebView2 Runtime。</p>

<p><a href="https://github.com/glyahh/personal-design-studio/releases/download/v1.0.0/Velora-1.0.0-Windows-x64-setup.exe">下载安装包</a>　 · 　<a href="https://github.com/glyahh/personal-design-studio/releases/download/v1.0.0/Velora-1.0.0-Windows-x64-setup.exe.sha256">下载校验文件</a></p>

<p><strong>第一次安装</strong>　运行安装包，选好安装目录。</p>

<p><strong>覆盖升级</strong>　先退出应用，把下列文件复制到其他目录备份，再运行新版安装包，选回原安装目录。</p>

<ul><li>素材库所在的整个文件夹 <code>%LOCALAPPDATA%\com.personal-design-studio.desktop\library</code></li><li>安装目录中已有的 <code>studio-config.json</code> 和 <code>studio-names.json</code>。</li></ul>

<p><strong>核对下载文件</strong>　把安装包和校验文件放在同一个文件夹，在该文件夹打开 PowerShell，运行下面的命令。结果为 <code>True</code> 表示校验值相符。若为 <code>False</code>，请重新下载后再核对。</p>

<pre><code>$file = 'Velora-1.0.0-Windows-x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected</code></pre>

<p>在画廊的「筛选和排序」里备份本机素材库。备份包含本机原图、草稿和偏好，ZIP 未加密。关闭同步后恢复，只补回缺失的内容。</p>

</details>

<a name="build"></a>
<details>
<summary><strong>Ⅴ　从源码构建</strong></summary>

<img align="right" src="media/compass.svg" width="16%" alt="">

<p><strong>在 Windows 上准备开发环境</strong></p>

<ul><li>Node.js 24.13.0 和 pnpm 10.28.0</li><li>Rust 1.97.1，使用 MSVC 工具链</li><li>Visual Studio C++ 生成工具和 Windows SDK</li></ul>

<p>在项目根目录运行这两条命令，启动开发窗口。</p>

<pre><code>pnpm install --frozen-lockfile
pnpm tauri dev</code></pre>

<p>如果需要生成 Windows 安装包，退出开发模式后运行下面的命令。</p>

<pre><code>pnpm tauri build --target x86_64-pc-windows-msvc --bundles nsis -- --locked</code></pre>

<p>安装包保存在 <code>src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis</code>。</p>

<p>公开版用代码绘制背景，不包含三张可选的本机图片。分发安装包前，请从干净的公开源码重新构建。</p>

</details>

<details>
<summary>同步配置与数据隐私</summary>

<table>
<thead><tr><th>存放位置</th><th>如何连接</th></tr></thead>
<tbody>
<tr><td>OneDrive</td><td>用 Microsoft 账号登录。首次配置时，填写 Microsoft Entra 桌面应用的客户端 ID。</td></tr>
<tr><td>Notion</td><td>把目标页面共享给内部集成，填入页面链接或 ID。选择本机集成，或手动填写密钥。</td></tr>
<tr><td>GitHub</td><td>填入私有仓库的 <code>所有者/仓库名</code> 和个人访问令牌。只给该仓库所需的 Contents 读写权限。</td></tr>
<tr><td>自定义文件夹</td><td>选好父目录后，Velora 会创建 <code>Personal Design Studio</code> 子目录。用你自己的同步工具传到其他设备。</td></tr>
</tbody>
</table>

<p>首次连接或切换同步位置时，Velora 会列出待上传、待取回和有冲突的作品，确认后再同步。</p>

<p>Agent 会把当前稿代码、修改要求、标注和参考资料发给你选的工具。使用远程模型前，请确认这些内容适合发送。色相、饱和度和亮度可以在本机直接调整。</p>

</details>

<p align="center"><sub><a href="#top">回到封面</a>　 · 　<a href="src-tauri/THIRD_PARTY_NOTICES.md">第三方声明</a>　 · 　<a href="LICENSE">MIT 许可</a>　 · 　<a href="https://github.com/glyahh/personal-design-studio/issues">反馈问题</a></sub></p>
