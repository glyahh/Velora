<a name="top"></a>
<p align="center"><a href="README.md">English</a> &nbsp;·&nbsp; <a href="README.zh-CN.md">简体中文</a> &nbsp;·&nbsp; <strong>日本語</strong> &nbsp;·&nbsp; <a href="README.ko.md">한국어</a></p>

<p align="center"><img src="media/cover.png" width="100%" alt="Velora"></p>

<p align="center"><a href="https://github.com/glyahh/Velora/releases/download/v0.5.7/Velora-0.5.7-Windows-x64-setup.exe"><img src="media/windows-ja.svg" width="264" alt="Windows 版を入手 0.5.7"></a></p>

<p align="center"><sub>Windows 用のデザイン素材集。気になる UI を集め、オフラインで動きを試し、Agent と一緒に細部を仕上げられます。</sub></p>

<p align="center"><sub><a href="https://github.com/glyahh/Velora/releases/tag/v0.5.7">更新内容</a>　 · 　<a href="https://github.com/glyahh/Velora/releases">過去のバージョン</a></sub></p>

<p align="center"><a href="#gallery"><picture><source media="(prefers-color-scheme: dark)" srcset="media/ja-tab0-gold.svg"><img src="media/ja-tab0.svg" width="31%" alt="ギャラリー"></picture></a> <a href="#sync"><picture><source media="(prefers-color-scheme: dark)" srcset="media/ja-tab1-gold.svg"><img src="media/ja-tab1.svg" width="31%" alt="クラウド同期"></picture></a> <a href="#agent"><picture><source media="(prefers-color-scheme: dark)" srcset="media/ja-tab2-gold.svg"><img src="media/ja-tab2.svg" width="31%" alt="Agent"></picture></a></p>

<a name="gallery"></a>
<details open>
<summary><strong>Ⅰ　ギャラリー</strong></summary>

<p>名前、タグ、技術名、ドメインを組み合わせて検索できます。複数の素材をまとめて分類したり、お気に入りに追加したりできます。</p>

<p align="center"><img width="100%" src="media/gallery.png" alt="青いベルベットに並ぶ五つの絵画"></p>

<p>ボタンやカードにポインターを重ねると、動きを試せます。気に入ったものはコードをコピーして、次のプロジェクトで使えます。</p>

</details>

<a name="sync"></a>
<details open>
<summary><strong>Ⅱ　クラウド同期</strong></summary>

<p>デスクトップで集めたコンポーネントを、ノートパソコンでもそのまま使えます。カバー画像とソースコードも一緒に同期されます。</p>

<p align="center"><picture><source media="(prefers-reduced-motion: reduce)" srcset="media/sky-chart.png"><img src="media/sky-chart.gif" width="100%" alt="山と海の間を行き交う金色の星"></picture></p>

<p>初期設定では素材をこの端末だけに保存します。同期先には OneDrive、Notion、GitHub のプライベートリポジトリ、任意のフォルダーを選べます。</p>

<p>カバーを変更しても元画像は端末に残ります。同期の対象はカバーです。元画像の移行にはバックアップを使ってください。</p>

</details>

<a name="agent"></a>
<details open>
<summary><strong>Ⅲ　Agent で仕上げる</strong></summary>

<p>一言の依頼から制作を始められます。ギャラリーの参考作品を選んだり、単体の HTML ファイルを読み込んだりすることもできます。キャンバス上で文字を直接編集し、複数の修正箇所にメモを付けて Agent に依頼できます。</p>

<p>初めて Agent を使う前に、Agent の設定でサービスとモデルを指定して保存してください。送信には料金が発生する場合があります。</p>

<blockquote>花びらの形はそのままで、赤をもう少し深く。花が開ききったら、いちばん外側の花びらだけを細い金の線で縁取って。</blockquote>

<p align="center"><img src="media/agent.png" width="100%" alt="鉛筆画、水彩画、金彩で描いたチューリップ"></p>

<p>過去の依頼を再送すると、そこから別の案を試せます。各案を比べて、作業を続ける稿を選びましょう。一部をコンポーネントとして保存したり、対応する作品を単一の HTML ファイルに書き出したりできます。作者名の表示は任意です。</p>

</details>

<hr>

<a name="install"></a>
<details>
<summary><strong>Ⅳ　インストールと更新</strong></summary>

<img align="right" src="media/key.svg" width="16%" alt="">

<p><strong>Windows 10 / 11 x64</strong><br>Microsoft Edge WebView2 Runtime が必要です。</p>

<p><a href="https://github.com/glyahh/Velora/releases/download/v0.5.7/Velora-0.5.7-Windows-x64-setup.exe">インストーラー</a>　 · 　<a href="https://github.com/glyahh/Velora/releases/download/v0.5.7/Velora-0.5.7-Windows-x64-setup.exe.sha256">チェックサム</a></p>

<p><strong>初回インストール</strong>　インストーラーを実行し、インストール先を選びます。</p>

<p><strong>更新する場合</strong>　アプリを終了し、次の項目を別の場所にバックアップしてください。新しいインストーラーで元のインストール先を選びます。</p>

<ul><li>素材ライブラリのフォルダー全体　<code>%LOCALAPPDATA%\com.personal-design-studio.desktop\library</code></li><li>インストール先にある設定ファイル　<code>studio-config.json</code> と <code>studio-names.json</code>。</li><li>端末専用の素材がある場合は、次のフォルダーも別途バックアップしてください <code>%LOCALAPPDATA%\com.personal-design-studio.desktop\local-art-05</code></li></ul>

<p><strong>ダウンロードの確認</strong>　両方のファイルを同じフォルダーに保存し、そこで PowerShell を開いて次のコマンドを実行します。結果が <code>True</code> ならチェックサムは一致しています。<code>False</code> なら両方のファイルをダウンロードし直して再確認してください。</p>

<pre><code>$file = 'Velora-0.5.7-Windows-x64-setup.exe'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -eq $expected</code></pre>

<p>ギャラリーの「同期設定」→「ローカルバックアップ」からライブラリをバックアップできます。暗号化されていない ZIP に元画像、下書き、設定が入ります。同期をオフにして復元すると、不足分だけが追加されます。</p>

</details>

<a name="build"></a>
<details>
<summary><strong>Ⅴ　ソースからビルド</strong></summary>

<img align="right" src="media/compass.svg" width="16%" alt="">

<p><strong>Windows で必要なもの</strong></p>

<ul><li>Node.js 24.13.0 と pnpm 10.28.0</li><li>Rust 1.97.1 と MSVC ツールチェーン</li><li>Visual Studio C++ ビルドツールと Windows SDK</li></ul>

<p>プロジェクトのルートで次のコマンドを実行すると、依存関係をインストールして開発用ウィンドウを開きます。</p>

<pre><code>pnpm install --frozen-lockfile
pnpm tauri dev</code></pre>

<p>検証済みの Windows インストーラーを作成するには、Microsoft Edge をインストールした Windows で、クリーンなチェックアウトから PowerShell で次のコマンドを実行します。</p>

<pre><code>$run = ".build/windows-$([guid]::NewGuid().ToString('N'))"
pnpm build --outDir "$run/frontend"
$env:VELORA_SMOKE_TOOLS = "$run/smoke-tools"
npm install --prefix $env:VELORA_SMOKE_TOOLS --ignore-scripts --no-audit --no-fund @playwright/test@1.57.0
node .github/velora-smoke.mjs "$run/frontend" "$run/edge-receipt.json"
node .github/velora-windows.mjs package "$run/edge-receipt.json" "$run/windows"</code></pre>

<p>インストーラーは <code>$run/windows/target/x86_64-pc-windows-msvc/release/bundle/nsis</code> に保存されます。ビルド記録には、検証済みのフロントエンドと実行ファイルおよびインストーラーのハッシュが含まれます。</p>

<p>公開版では背景をコードで描画し、非公開の画像や音声は同梱しません。好みを調べるテストの一部の試聴には端末上の素材が必要です。配布用のインストーラーは公開ソースを新たに取得してビルドしてください。</p>

</details>

<details>
<summary>同期設定とプライバシー</summary>

<table>
<thead><tr><th>同期先</th><th>接続方法</th></tr></thead>
<tbody>
<tr><td>OneDrive</td><td>Microsoft アカウントでサインインします。初回は Microsoft Entra デスクトップアプリのクライアント ID を入力します。</td></tr>
<tr><td>Notion</td><td>対象ページを内部インテグレーションに共有し、ページのリンクか ID を入力します。ローカルの設定を選ぶか、シークレットを手入力します。</td></tr>
<tr><td>GitHub</td><td>プライベートリポジトリを <code>所有者/リポジトリ名</code> の形式で指定し、個人用アクセストークンを入力します。Contents の読み書き権限は対象リポジトリだけに付与してください。</td></tr>
<tr><td>指定フォルダー</td><td>指定した場所に <code>Personal Design Studio</code> フォルダーを作成します。端末間の転送にはお使いの同期ツールをご利用ください。</td></tr>
</tbody>
</table>

<p>初回接続時や同期先を変更したときは、アップロード、ダウンロード、競合の一覧を確認してから同期できます。</p>

<p>送信ボタンをクリックするか Enter キーを押すと制作が始まります。過去のメッセージを再送する際は確認が必要です。選択に応じて、コード、指示、注釈、参考資料、好みの設定、スクリーンショットがツールに渡ります。料金は各サービスでご確認ください。色相、彩度、明るさは端末上で調整できます。</p>

</details>

<p align="center"><sub><a href="#top">先頭に戻る</a>　 · 　<a href="src-tauri/THIRD_PARTY_NOTICES.md">サードパーティに関する表記</a>　 · 　<a href="LICENSE">MIT ライセンス</a>　 · 　<a href="https://github.com/glyahh/Velora/issues">問題を報告</a></sub></p>
