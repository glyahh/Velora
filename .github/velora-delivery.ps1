param(
    [string] $InstallDirectory = 'D:/PersonalDesignStudio'
)

function Invoke-DeliveryStep([string]$Node, [string[]]$Arguments, [string]$Log, [switch]$Quiet) {
    $PSNativeCommandUseErrorActionPreference = $false
    $writer = [IO.File]::CreateText($Log)
    $writer.AutoFlush = $true
    $encoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        & $Node @Arguments 2>&1 | ForEach-Object {
            $writer.WriteLine($_.ToString())
            if (!$Quiet) { Write-Host $_ }
        }
        if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE). See $Log" }
    } finally {
        [Console]::OutputEncoding = $encoding
        $writer.Dispose()
    }
}

function Read-DeliveryBrowserLog([string]$Log, [int]$Discovered) {
    $lines = [regex]::Replace((Get-Content -LiteralPath $Log -Raw -Encoding utf8), '\x1B\[[0-?]*[ -/]*[@-~]', '')
    $scheduled = [regex]::Matches($lines, '(?m)^\s*Running (\d+) tests? using\b')
    $passed = [regex]::Matches($lines, '(?m)^\s*(\d+) passed \(')
    $entries = [regex]::Matches($lines, '(?m)^预览入口 "([^"\r\n]+)"\s*$')
    if ($scheduled.Count -ne 1 -or $passed.Count -ne 1 -or $entries.Count -ne 1 -or
        $Discovered -lt 1 -or [int]$scheduled[0].Groups[1].Value -ne $Discovered -or
        [int]$passed[0].Groups[1].Value -ne $Discovered) {
        throw "Full browser acceptance is required. See $Log"
    }
    [pscustomobject]@{ Tests = [int]$passed[0].Groups[1].Value; Entry = $entries[0].Groups[1].Value }
}

function Invoke-DeliveryBrowser($Run) {
    $listing = Join-Path $Run.Evidence 'browser-list.log'
    Invoke-DeliveryStep $Run.Node @('tests/node_modules/@playwright/test/cli.js', 'test', '--list', '--forbid-only') $listing -Quiet
    $total = [regex]::Match((Get-Content -LiteralPath $listing -Raw), '(?m)^\s*Total: (\d+) tests? in \d+ files?\s*$')
    if (!$total.Success) { throw "The browser suite could not be counted. See $listing" }
    $log = Join-Path $Run.Evidence 'browser.log'
    Invoke-DeliveryStep $Run.Node @('.agents/skills/studio-mode/verify-ui.mjs', '--app') $log
    Read-DeliveryBrowserLog $log ([int]$total.Groups[1].Value)
}

function New-DeliveryPackage($Run, $Browser) {
    $directory = Join-Path $Run.Evidence 'package'
    Invoke-DeliveryStep $Run.Node @("$PSScriptRoot/velora-windows.mjs", 'package-app', $Browser.Entry, $directory) (
        Join-Path $Run.Evidence 'package.log')
    $receipt = Join-Path $directory 'package-receipt.json'
    $package = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
    if ($package.frontend.entry -cne $Browser.Entry) {
        throw 'The package receipt is for a different browser acceptance run.'
    }
    $version = (Get-Content -Raw -LiteralPath "$PSScriptRoot/../package.json" | ConvertFrom-Json).version.Replace('+', '.')
    foreach ($path in $package.executable.path, $package.installer.path) {
        $info = (Get-Item -LiteralPath $path).VersionInfo
        if ($package.version -ne $version -or $info.ProductVersion -ne $version -or $info.FileVersion -ne $version) {
            throw "Expected Windows version $version on $path"
        }
    }
    $install = @{ Installer = $package.installer.path; PackageReceipt = $receipt; Node = $Run.Node; VerifyOnly = $true }
    $verified = & "$PSScriptRoot/velora-install.ps1" @install | ConvertFrom-Json
    [pscustomobject]@{ Receipt = $receipt; Package = $package; Verified = $verified }
}

function Get-DeliveryDirectory([string]$Path, [switch]$CheckParents) {
    $directory = Get-Item -LiteralPath $Path -Force
    if (!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a regular directory at $Path"
    }
    if ($CheckParents) {
        for ($parent = $directory.Parent; $parent; $parent = $parent.Parent) {
            if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $($parent.FullName)" }
        }
    }
    $directory.FullName
}

function Get-DeliveryFiles([string]$Path) {
    $directory = Get-DeliveryDirectory $Path
    foreach ($item in Get-ChildItem -LiteralPath $directory -Force) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $($item.FullName)" }
        if ($item.PSIsContainer) { Get-DeliveryFiles $item.FullName }
        elseif ($item.Name -notlike '*.sqlite3-shm') { $item }
    }
}

function Get-DeliveryProfileFiles([string]$Profile) {
    foreach ($name in 'library', 'catalog', 'local-art-05') {
        $directory = Join-Path $Profile $name
        if (Test-Path -LiteralPath $directory) { Get-DeliveryFiles $directory }
    }
}

function Close-DeliveryApplication([string]$Executable) {
    $name = [IO.Path]::GetFileNameWithoutExtension($Executable)
    foreach ($process in Get-Process -Name $name -ErrorAction SilentlyContinue) {
        if ($process.Path -ine $Executable) { throw "Another copy of $name is running." }
        if ($process.HasExited) { continue }
        if (!$process.CloseMainWindow() -or !$process.WaitForExit(15000)) {
            throw 'The existing application did not close normally. The upgrade has stopped.'
        }
    }
}

function Copy-DeliveryFile([IO.FileInfo]$File, [string]$Backup, [string]$Relative) {
    if ($File.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $($File.FullName)" }
    $destination = [IO.Path]::GetFullPath((Join-Path $Backup $Relative))
    if (!$destination.StartsWith($Backup + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Backup file resolved outside $Backup"
    }
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
    $hash = (Get-FileHash -LiteralPath $File.FullName -Algorithm SHA256).Hash
    [IO.File]::Copy($File.FullName, $destination, $false)
    if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $hash) {
        throw "The backup copy differs at $Relative"
    }
    [pscustomobject]@{ Original = $File.FullName; Copy = $Relative; Bytes = $File.Length; Sha256 = $hash }
}

function Assert-DeliveryFiles([object[]]$Files) {
    foreach ($file in $Files) {
        $original = Get-Item -LiteralPath $file.Original -Force
        if ($original.PSIsContainer -or ($original.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-FileHash -LiteralPath $original.FullName -Algorithm SHA256).Hash -ne $file.Sha256) {
            throw "An original file changed at $($file.Original)"
        }
    }
}

function Save-DeliveryBackup($Run, [string]$Profile, [string]$Executable) {
    $Profile = Get-DeliveryDirectory $Profile -CheckParents
    $database = 'library/v1/library.sqlite3'
    if (!(Test-Path -LiteralPath (Join-Path $Profile $database) -PathType Leaf)) {
        throw "No existing library was found at $Profile"
    }
    $archive = $Run.InstallDirectory.TrimEnd([IO.Path]::DirectorySeparatorChar) + '-Backups'
    $null = [IO.Directory]::CreateDirectory($archive)
    $archive = Get-DeliveryDirectory $archive -CheckParents
    $backup = Join-Path $archive ((Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    if (Test-Path -LiteralPath $backup) { throw "Backup destination already exists at $backup" }
    $null = [IO.Directory]::CreateDirectory($backup)
    Write-Host "Backing up the existing library to $backup"

    $profileFiles = @(
        foreach ($file in Get-DeliveryProfileFiles $Profile) {
            $relative = [IO.Path]::GetRelativePath($Profile, $file.FullName)
            Copy-DeliveryFile $file $backup (Join-Path 'profile' $relative)
        }
    )
    $programFiles = @(
        Copy-DeliveryFile (Get-Item -LiteralPath $Executable -Force) $backup (Join-Path 'program' ([IO.Path]::GetFileName($Executable)))
        foreach ($name in 'uninstall.exe', 'THIRD_PARTY_NOTICES.md', 'studio-config.json', 'studio-names.json') {
            $file = Join-Path $Run.InstallDirectory $name
            if (Test-Path -LiteralPath $file) {
                Copy-DeliveryFile (Get-Item -LiteralPath $file -Force) $backup (Join-Path 'program' $name)
            }
        }
    )
    $files = $profileFiles + $programFiles
    ConvertTo-Json -InputObject $files -Depth 4 | Set-Content -LiteralPath (Join-Path $backup 'files.json') -Encoding utf8
    $before = Join-Path $backup 'library-before.json'
    Invoke-DeliveryStep $Run.Node @("$PSScriptRoot/velora-library-proof.mjs", (Join-Path $backup "profile/$database"), $before) (
        Join-Path $Run.Evidence 'backup.log')
    Assert-DeliveryFiles $files
    $currentFiles = @(Get-DeliveryProfileFiles $Profile | ForEach-Object FullName)
    if (@(Compare-Object @($profileFiles.Original) $currentFiles).Count) { throw 'Library files changed during backup.' }
    $receipt = [pscustomobject]@{
        Directory = $backup
        FileCount = $files.Count
        PreviousExecutableSha256 = $programFiles[0].Sha256
        LibraryBefore = $before
    }
    $receipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Run.Evidence 'backup-receipt.json') -Encoding utf8
    Write-Host "Verified $($files.Count) backup files."
    [pscustomobject]@{ Receipt = $receipt; Files = $files; Database = Join-Path $Profile $database }
}

function Install-DeliveryCandidate($Run, $Candidate, $Backup) {
    $install = @{
        Installer = $Candidate.Verified.installer; PackageReceipt = $Candidate.Receipt
        InstallDirectory = $Run.InstallDirectory; Node = $Run.Node; BackupFiles = $Backup.Files
    }
    & "$PSScriptRoot/velora-install.ps1" @install
}

function Open-DeliveryWindow($Run, [string]$Executable, [string]$ExpectedHash) {
    if ((Get-FileHash -LiteralPath $Executable -Algorithm SHA256).Hash -ne $ExpectedHash) {
        throw 'The installed executable changed before launch.'
    }
    $process = Start-Process -FilePath $Executable -WorkingDirectory $Run.InstallDirectory -WindowStyle Normal -PassThru
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        $process.Refresh()
        if ($process.HasExited) { throw "The installed application exited with code $($process.ExitCode)." }
        if ($process.MainWindowHandle -ne [IntPtr]::Zero -and $process.MainWindowTitle -eq 'Velora') { break }
        Start-Sleep -Milliseconds 250
    } while ($watch.Elapsed.TotalSeconds -lt 45)
    if ($process.MainWindowTitle -ne 'Velora' -or $process.MainWindowHandle -eq [IntPtr]::Zero -or $process.Path -ine $Executable) {
        throw 'The verified executable did not display its Velora window.'
    }
    return $process
}

function Start-DeliveryApplication($Run, $Candidate, $Backup, [string]$Executable) {
    $process = Open-DeliveryWindow $Run $Executable $Candidate.Verified.executableSha256
    $after = Join-Path $Run.Evidence 'library-after-launch.json'
    Invoke-DeliveryStep $Run.Node @("$PSScriptRoot/velora-library-proof.mjs", $Backup.Database, $after, $Backup.Receipt.LibraryBefore) (
        Join-Path $Run.Evidence 'library-after-launch.log')
    [pscustomobject]@{ Path = $process.Path; PID = $process.Id; LibraryProof = $after }
}

function Invoke-VeloraDelivery($Run) {
    $browser = Invoke-DeliveryBrowser $Run
    $candidate = New-DeliveryPackage $Run $browser
    $identity = $candidate.Verified.application
    $lock = [Threading.Mutex]::new($false, "Local\VeloraRelease-$($identity.identifier)")
    $ownsLock = $false
    try {
        try { $ownsLock = $lock.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $ownsLock = $true }
        if (!$ownsLock) { throw 'Another delivery is already using this application profile.' }
        $profile = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $identity.identifier
        $executable = Join-Path $Run.InstallDirectory $identity.executable
        if (!(Test-Path -LiteralPath $executable -PathType Leaf)) { throw "No existing application was found at $executable" }
        Close-DeliveryApplication $executable
        $backup = Save-DeliveryBackup $Run $profile $executable
        Install-DeliveryCandidate $Run $candidate $backup
        $started = Start-DeliveryApplication $Run $candidate $backup $executable
        $result = [pscustomobject]@{
            BrowserTests = $browser.Tests
            FrontendEntry = $browser.Entry
            EmbeddedFiles = $candidate.Package.embedded.files
            PackageReceipt = $candidate.Receipt
            InstallerSha256 = $candidate.Verified.installerSha256
            ExecutableSha256 = $candidate.Verified.executableSha256
            Backup = $backup.Receipt
            Installed = $started
        }
        $result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $Run.Evidence 'delivery-receipt.json') -Encoding utf8
        $result
    } finally {
        if ($ownsLock) { $lock.ReleaseMutex() }
        $lock.Dispose()
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    if (!$IsWindows) { throw 'Velora delivery requires Windows.' }
    $source = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).ProviderPath
    $version = (Get-Content -LiteralPath (Join-Path $source '.node-version') -Raw).Trim().TrimStart('v')
    $pinned = Join-Path $source "../toolchain/node-v$version-npm/package/bin/node.exe"
    $node = if (Test-Path -LiteralPath $pinned -PathType Leaf) {
        (Resolve-Path -LiteralPath $pinned).ProviderPath
    } else {
        (Get-Command node.exe -ErrorAction Stop).Source
    }
    if ((& $node --version) -ne "v$version") { throw "Velora delivery requires Node v$version." }
    $installed = Get-DeliveryDirectory $InstallDirectory -CheckParents
    $evidence = Join-Path $source ('.build/windows-delivery/run-' + [guid]::NewGuid().ToString('N'))
    $null = [IO.Directory]::CreateDirectory($evidence)
    Write-Host "Delivery evidence will be saved at $evidence"
    Push-Location -LiteralPath $source
    $previousPath = $env:Path
    try {
        $env:Path = [IO.Path]::GetDirectoryName($node) + [IO.Path]::PathSeparator + $previousPath
        Invoke-VeloraDelivery ([pscustomobject]@{ Node = $node; Evidence = $evidence; InstallDirectory = $installed }) |
            ConvertTo-Json -Depth 5
    } finally {
        $env:Path = $previousPath
        Pop-Location
    }
}
