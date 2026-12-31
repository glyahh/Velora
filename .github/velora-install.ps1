param(
    [Parameter(Mandatory)] [string] $Installer,
    [Parameter(Mandatory)] [string] $PackageReceipt,
    [string] $InstallDirectory,
    [string] $Node = 'node.exe',
    [object[]] $BackupFiles,
    [switch] $VerifyOnly
)

$ErrorActionPreference = 'Stop'
$gate = Join-Path $PSScriptRoot 'velora-windows.mjs'
$installerPath = (Resolve-Path -LiteralPath $Installer).ProviderPath
$receiptPath = (Resolve-Path -LiteralPath $PackageReceipt).ProviderPath
$encoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $verified = & $Node $gate verify-install $receiptPath $installerPath
} finally {
    [Console]::OutputEncoding = $encoding
}
if ($LASTEXITCODE -ne 0) { throw 'Installation blocked: Windows package verification failed.' }
$package = $verified | ConvertFrom-Json
$installerPath = $package.installer
if ($VerifyOnly) {
    $package | ConvertTo-Json
    return
}
if (!$InstallDirectory) { throw 'Specify the installation directory.' }
if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($package.application.executable)) -ErrorAction SilentlyContinue) {
    throw 'Close the existing application before verifying the upgrade.'
}

$application = Join-Path $InstallDirectory $package.application.executable
$profile = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $package.application.identifier
$protectedFiles = @(
    foreach ($name in 'studio-config.json', 'studio-names.json') {
        $path = Join-Path $InstallDirectory $name
        if (Test-Path -LiteralPath $path -PathType Leaf) { Get-Item -LiteralPath $path }
    }
    foreach ($name in 'library', 'catalog') {
        $directory = Join-Path $profile $name
        if (Test-Path -LiteralPath $directory) {
            Get-ChildItem -LiteralPath $directory -File -Recurse -Force |
                Where-Object { $_.Name -notlike '*.sqlite3-shm' }
        }
    }
)

$baseline = @(
    foreach ($file in $protectedFiles) { Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 }
)
$installerArgs = @('/S')
if (Test-Path -LiteralPath $application -PathType Leaf) {
    $installerArgs += '/UPDATE'
}
$installerArgs += "/D=$InstallDirectory"
if ((Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash -ne $package.installerSha256) {
    throw 'Installation blocked: the installer changed after verification.'
}
if ($PSBoundParameters.ContainsKey('BackupFiles')) {
    $expected = @{}
    foreach ($file in $BackupFiles) { $expected[$file.Original] = $file.Sha256 }
    if (!$expected.ContainsKey($application)) { throw 'Installation blocked: the old executable has no backup.' }
    foreach ($file in $baseline) {
        if ($expected[$file.Path] -ne $file.Hash) { throw "Installation blocked: $($file.Path) changed after backup." }
        $expected.Remove($file.Path)
    }
    foreach ($path in $expected.Keys) {
        if (!(Test-Path -LiteralPath $path -PathType Leaf) -or
            (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $expected[$path]) {
            throw "Installation blocked: $path changed after backup."
        }
    }
    if (Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($application)) -ErrorAction SilentlyContinue) {
        throw 'Installation blocked: the existing application reopened after backup.'
    }
}
$install = Start-Process -FilePath $installerPath -ArgumentList $installerArgs -WindowStyle Hidden -Wait -PassThru
if ($install.ExitCode -ne 0) { throw "Installer returned $($install.ExitCode)" }

if ((Get-FileHash -LiteralPath $application -Algorithm SHA256).Hash -ne $package.executableSha256) {
    throw 'The installed executable differs from the verified candidate. Stop before launching it.'
}

foreach ($file in $baseline) {
    if (!(Test-Path -LiteralPath $file.Path -PathType Leaf) -or
        (Get-FileHash -LiteralPath $file.Path -Algorithm SHA256).Hash -ne $file.Hash) {
        throw "Upgrade changed $($file.Path). Stop before launching the new client and compare the backup."
    }
}
Write-Host "Verified $($protectedFiles.Count) existing configuration and library files before first launch."
