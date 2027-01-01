<a name="top"></a>
<p align="center"><strong>English</strong> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a> &nbsp;·&nbsp; <a href="README.ja.md">日本語</a> &nbsp;·&nbsp; <a href="README.ko.md">한국어</a></p>

<p align="center"><img src="media/cover.png" width="100%" alt="Velora"></p>

<p align="center"><a href="https://github.com/glyahh/Velora/releases/download/v0.5.7/Velora-0.5.7-Windows-x64-setup.exe"><img src="media/windows-en.svg" width="264" alt="Windows download 0.5.7"></a></p>

<p align="center"><sub>A local-first design studio for Windows. Collect UI references, try interactions offline, and refine your work with Agent.</sub></p>

<p align="center"><sub><a href="https://github.com/glyahh/Velora/releases/tag/v0.5.7">Release notes</a>　 · 　<a href="https://github.com/glyahh/Velora/releases">All releases</a></sub></p>

<p align="center"><a href="#gallery"><picture><source media="(prefers-color-scheme: dark)" srcset="media/en-tab0-gold.svg"><img src="media/en-tab0.svg" width="31%" alt="Gallery"></picture></a> <a href="#sync"><picture><source media="(prefers-color-scheme: dark)" srcset="media/en-tab1-gold.svg"><img src="media/en-tab1.svg" width="31%" alt="Cloud sync"></picture></a> <a href="#agent"><picture><source media="(prefers-color-scheme: dark)" srcset="media/en-tab2-gold.svg"><img src="media/en-tab2.svg" width="31%" alt="Agent"></picture></a></p>

<a name="gallery"></a>
<details open>
<summary><strong>Ⅰ　Gallery</strong></summary>

<p>Combine names, tags, technologies and domains in one search. Select several pieces to organize or favorite them together.</p>

<p align="center"><img width="100%" src="media/gallery.png" alt="Five framed paintings on blue velvet"></p>

<p>Hover over a button or card to try it out. When you find an interaction you like, copy the code into your next project.</p>

</details>

<a name="sync"></a>
<details open>
<summary><strong>Ⅱ　Cloud sync</strong></summary>

<p>Pick up on your laptop where you left off on your desktop. Velora syncs each component with its cover and source code.</p>

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="media/sky-chart.png"><img src="media/sky-chart.gif" width="100%" alt="Gold stars travel between mountain and sea"></picture></p>

<p>Your library stays on your computer until you turn on sync. Choose OneDrive, Notion, a private GitHub repository or a folder of your own.</p>

<p>Changing a cover keeps the original image on this device. Sync transfers the cover. Use a local backup to move the original.</p>

</details>

<a name="agent"></a>
<details open>
<summary><strong>Ⅲ　Refine with Agent</strong></summary>

<p>Start with a prompt, a gallery reference or a self-contained HTML file. Edit text directly on the canvas or mark several changes for Agent.</p>

<p>Before your first Agent request, open Settings in Agent, configure your provider and model, and save. Sending a request may incur charges.</p>

<blockquote>Keep the shape of the petals. Deepen the red a little. Once the flower opens fully, trace the outer petals with a fine gold line.</blockquote>

<p align="center"><img src="media/agent.png" width="100%" alt="A tulip in pencil, watercolor and gold leaf"></p>

<p>Resend an earlier request to explore a new branch. Compare the results and choose which version to keep working on. Save a selection as a reusable component, or export a supported piece as a single HTML file with an optional author credit.</p>

</details>

<hr>

<a name="install"></a>
<details>
<summary><strong>Ⅳ　Install or update</strong></summary>

<img align="right" src="media/key.svg" width="16%" alt="">

<p><strong>Windows 10 / 11 x64</strong><br>The app requires the Microsoft Edge WebView2 Runtime.</p>

<p><a href="https://github.com/glyahh/Velora/releases/download/v0.5.7/Velora-0.5.7-Windows-x64-setup.exe">Download installer</a>　 · 　<a href="https://github.com/glyahh/Velora/releases/download/v0.5.7/Velora-0.5.7-Windows-x64-setup.exe.sha256">Download checksum</a></p>

<p><strong>First installation</strong> Run the installer and choose where to install the app.</p>

<p><strong>Updating</strong> Quit the app and back up the following items to another folder. Run the new installer and select the existing installation folder.</p>

<ul><li>The entire library folder <code>%LOCALAPPDATA%\com.personal-design-studio.desktop\library</code></li><li>If present in the installation folder, back up <code>studio-config.json</code> and <code>studio-names.json</code>.</li><li>Keep a separate copy of any local artwork in <code>%LOCALAPPDATA%\com.personal-design-studio.desktop\local-art-05</code></li></ul>

<p><strong>Verify the download</strong> Save both files in one folder, open PowerShell there and run the following commands. A result of <code>True</code> means the checksums match. If you get <code>False</code>, download both files again and retry.</p>

<pre><code>$file = 'Velora-0.5.7-Windows-x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected</code></pre>

<p>Open Gallery → Sync settings → Local backup to back up your library. The unencrypted ZIP includes local originals, drafts and preferences. Turn off sync to restore missing items without replacing existing work.</p>

</details>

<a name="build"></a>
<details>
<summary><strong>Ⅴ　Build from source</strong></summary>

<img align="right" src="media/compass.svg" width="16%" alt="">

<p><strong>Windows prerequisites</strong></p>

<ul><li>Node.js 24.13.0 and pnpm 10.28.0</li><li>Rust 1.97.1 with the MSVC toolchain</li><li>Visual Studio C++ Build Tools and the Windows SDK</li></ul>

<p>Run these commands in the project root to install dependencies and launch Velora in development mode.</p>

<pre><code>pnpm install --frozen-lockfile
pnpm tauri dev</code></pre>

<p>To build a checked Windows installer, use PowerShell in a clean checkout with Microsoft Edge installed.</p>

<pre><code>$run = ".build/windows-$([guid]::NewGuid().ToString('N'))"
pnpm build --outDir "$run/frontend"
$env:VELORA_SMOKE_TOOLS = "$run/smoke-tools"
npm install --prefix $env:VELORA_SMOKE_TOOLS --ignore-scripts --no-audit --no-fund @playwright/test@1.57.0
node .github/velora-smoke.mjs "$run/frontend" "$run/edge-receipt.json"
node .github/velora-windows.mjs package "$run/edge-receipt.json" "$run/windows"</code></pre>

<p>The installer is saved in <code>$run/windows/target/x86_64-pc-windows-msvc/release/bundle/nsis</code>. The package receipt records the checked frontend and the executable and installer hashes.</p>

<p>Public builds draw the background in code and exclude private images and audio. Some listening samples in the preference test require local media. Build from a fresh public checkout before distributing an installer.</p>

</details>

<details>
<summary>Sync settings and privacy</summary>

<table>
<thead><tr><th>Destination</th><th>Connection</th></tr></thead>
<tbody>
<tr><td>OneDrive</td><td>Sign in with Microsoft. For the initial setup, enter your Microsoft Entra desktop application client ID.</td></tr>
<tr><td>Notion</td><td>Share the target page with your internal integration and enter its URL or ID. Select a local integration or enter the secret manually.</td></tr>
<tr><td>GitHub</td><td>Enter the private repository as <code>owner/repository</code> and provide a personal access token. Grant Contents read and write access only for that repository.</td></tr>
<tr><td>Custom folder</td><td>Velora creates a subfolder named <code>Personal Design Studio</code> in the folder you choose. Use your own sync tool to transfer it between devices.</td></tr>
</tbody>
</table>

<p>When you connect or switch destinations, review uploads, downloads and conflicts before confirming the sync.</p>

<p>Click Send or press Enter to start creating. Resending a previous message still requires confirmation. Depending on your choices, the tool can receive code, instructions, annotations, references, preferences and screenshots. Check your provider’s charges. You can adjust hue, saturation and brightness locally.</p>

</details>

<p align="center"><sub><a href="#top">Back to top</a>　 · 　<a href="src-tauri/THIRD_PARTY_NOTICES.md">Third-party notices</a>　 · 　<a href="LICENSE">MIT license</a>　 · 　<a href="https://github.com/glyahh/Velora/issues">Report an issue</a></sub></p>
