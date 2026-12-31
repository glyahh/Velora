param([Parameter(Mandatory)] [string] $PackageReceipt)

$ErrorActionPreference = 'Stop'
# NSIS also writes HKCU and shortcuts. A temporary install path alone is not isolation.
if (!$IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'This upgrade requires a disposable GitHub-hosted Windows VM.'
}
. "$PSScriptRoot/velora-delivery.ps1"

$work = (New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('upgrade-' + [guid]::NewGuid()))).FullName
$install = Join-Path $work 'Velora'
$run = [pscustomobject]@{ InstallDirectory = $install; Evidence = $work; Node = (Get-Command node.exe).Source }
$package = Get-Content -Raw -LiteralPath $PackageReceipt | ConvertFrom-Json
$verified = & "$PSScriptRoot/velora-install.ps1" -PackageReceipt $PackageReceipt -Installer $package.installer.path -VerifyOnly | ConvertFrom-Json
$candidate = [pscustomobject]@{ Receipt = $PackageReceipt; Verified = $verified }
$data = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $verified.application.identifier
$app = Join-Path $install $verified.application.executable
$uninstall = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Personal Design Studio'
if ((Test-Path -LiteralPath $data) -or (Test-Path -LiteralPath $uninstall) -or
    (Test-Path -LiteralPath 'HKCU:\Software\personal-design-studio\Personal Design Studio')) {
    throw 'The test requires a fresh user profile.'
}

$old = Join-Path $work 'previous.exe'
$oldDigest = 'f9c620225aa3d6a16883476c2427fd34f5580c3aea16e664384224b8a6078edf'
Invoke-WebRequest 'https://github.com/glyahh/Velora/releases/download/v0.4.1/Velora-0.4.1-Windows-x64-setup.exe' -OutFile $old -MaximumRetryCount 2
if ((Get-FileHash -LiteralPath $old).Hash -ne $oldDigest) { throw 'Unexpected 0.4.1 release asset.' }
$setup = Start-Process -FilePath $old -WindowStyle Hidden -ArgumentList @('/S', "/D=$install") -Wait -PassThru
if ($setup.ExitCode -ne 0 -or (Get-Item -LiteralPath $app).VersionInfo.ProductVersion -ne '0.4.1') {
    throw 'Failed to install the previous release.'
}
$oldHash = (Get-FileHash -LiteralPath $app).Hash
$previous = Open-DeliveryWindow $run $app $oldHash
Close-DeliveryApplication $app
if (!$previous.HasExited -or $previous.ExitCode -ne 0) { throw 'Previous release did not exit cleanly.' }

# Add synthetic records to the database initialized by the released application.
$database = Join-Path $data 'library/v1/library.sqlite3'
if (!(Test-Path -LiteralPath $database -PathType Leaf)) { throw 'Missing previous library.' }
@'
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
const db = new DatabaseSync(process.argv[2]);
const cover = "data:image/png;base64," + readFileSync("src-tauri/icons/app.png").toString("base64");
const insert = db.prepare("INSERT INTO records(id,body,revision,shared,dirty) VALUES(?,?,?,0,0)");
for (const trashed of [false, true]) {
  const id = randomUUID();
  const body = { id, name: "Upgrade example", kind: "外部资源库", status: "仅参考", cover, tags: [], technology: [],
    favorite: false, notionUrl: "", license: "", lastEdited: new Date().toISOString(), versionKey: null, trashed };
  insert.run(id, JSON.stringify(body), randomUUID());
  db.prepare("INSERT INTO originals VALUES(?,?)").run(id, cover);
}
const setting = db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)");
const key = "draft:" + randomUUID();
setting.run(key, JSON.stringify({ revision: 1, versions: [{ id: randomUUID(), html: "<!doctype html><p>Example</p>" }] }));
setting.run("revision:" + key, "1");
setting.run("brief:" + key, "Unsent example");
setting.run("entryArtworkRemoved", "1");
db.close();
'@ | & $run.Node --input-type=module - $database
if ($LASTEXITCODE) { throw 'Failed to populate the old library.' }
$backup = Save-DeliveryBackup $run $data $app
$before = (Get-Content -Raw -LiteralPath $backup.Receipt.LibraryBefore | ConvertFrom-Json).summary
foreach ($field in 'assets','trashed','originals','drafts','draftVersions','settings') {
    if ($before.$field -lt 1) { throw "Empty baseline for $field" }
}
Install-DeliveryCandidate $run $candidate $backup
$installed = (Get-FileHash -LiteralPath $app).Hash.ToLowerInvariant()
if ($installed -eq $oldHash -or $installed -ne $verified.executableSha256 -or
    (Get-Item -LiteralPath $app).VersionInfo.ProductVersion -ne $package.version.Replace('+', '.')) {
    throw 'Upgrade did not install the exact NSIS payload.'
}
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Velora.lnk'
if (!(Test-Path -LiteralPath $desktop)) { throw 'Missing Velora desktop shortcut.' }
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($desktop)
if ($link.TargetPath -ne $app -or $link.Arguments) { throw 'Desktop shortcut points to a different application.' }
$started = Start-DeliveryApplication $run $candidate $backup $app
Close-DeliveryApplication $app
$after = Get-Content -Raw -LiteralPath $started.LibraryProof | ConvertFrom-Json
$closed = Join-Path $work 'library-after-exit.json'
Invoke-DeliveryStep $run.Node @("$PSScriptRoot/velora-library-proof.mjs", $database, $closed, $backup.Receipt.LibraryBefore) (
    Join-Path $work 'library-after-exit.log')
$proof = [ordered]@{
    previous = '0.4.1'; previousInstallerSha256 = $oldDigest; previousExecutableSha256 = $oldHash
    version = $package.version; source = $package.frontend.source; installerSha256 = $verified.installerSha256
    installedSha256 = $installed; backupFiles = $backup.Receipt.FileCount; before = $before
    afterLaunch = $after.summary; comparisons = $after.comparisons
    afterExit = Get-Content -Raw -LiteralPath $closed | ConvertFrom-Json
    desktopShortcutVerified = $true
}
$proof | ConvertTo-Json -Depth 6 | Tee-Object -FilePath (Join-Path (Split-Path -Parent $PackageReceipt) 'upgrade-proof.json')
