$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/velora-delivery.ps1"

function Assert-Rejected([scriptblock]$Operation, [string]$Expected) {
    try {
        & $Operation
    } catch {
        if ($_ -notmatch $Expected) { throw }
        return
    }
    throw "Expected delivery to stop with $Expected"
}

$scratch = Join-Path ([IO.Path]::GetTempPath()) ('velora-delivery-test-' + [guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($scratch)
try {
    $node = (Get-Command node.exe).Source
    $log = Join-Path $scratch 'browser.log'
    $entry = Join-Path $scratch 'dist/index.html'
    $report = "Running 3 tests using 2 workers", '  3 passed (1s)', ('预览入口 "' + $entry + '"')
    $report | Set-Content -LiteralPath $log -Encoding utf8
    $result = Read-DeliveryBrowserLog $log 3
    if ($result.Tests -ne 3 -or $result.Entry -cne $entry) { throw 'The exact accepted entry must reach packaging.' }
    $incomplete = @($report[0], '  2 passed (1s)', $report[2])
    $incomplete | Set-Content -LiteralPath $log -Encoding utf8
    Assert-Rejected { Read-DeliveryBrowserLog $log 3 } 'Full browser acceptance is required'
    $report | Set-Content -LiteralPath $log -Encoding utf8
    Assert-Rejected { Read-DeliveryBrowserLog $log 5 } 'Full browser acceptance is required'
    Write-Host 'Partial browser acceptance is rejected.'

    # Compare a synthetic library before and after reopening, without accessing a user profile.
    @'
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
const [, , proof, scratch] = process.argv;
const path = join(scratch, "reopen.sqlite3");
const db = new DatabaseSync(path);
db.exec(`
  CREATE TABLE records(id TEXT, body TEXT);
  CREATE TABLE originals(id TEXT, data TEXT);
  CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT);
  INSERT INTO settings VALUES
    ('revision:draft', '7'), ('revision:draft:sample', '5'),
    ('continuity:personal', 'private example'), ('continuity:draft:sample', 'project example');
`);
function capture(name, baseline, expected) {
  const out = join(scratch, name + ".json");
  const result = spawnSync(process.execPath, [proof, path, out, ...baseline], { encoding: "utf8" });
  assert.equal(result.status, expected, result.stderr);
  return out;
}
const before = capture("before", [], 0);
assert(!readFileSync(before, "utf8").includes("example"));
capture("same", [before], 0);
db.exec(`
  UPDATE settings SET value='8' WHERE key='revision:draft';
  DELETE FROM settings WHERE key='revision:draft:sample';
  UPDATE settings SET value='changed' WHERE key='continuity:personal';
  DELETE FROM settings WHERE key='continuity:draft:sample';
`);
db.close();
const after = capture("changed", [before], 2);
const { comparisons } = JSON.parse(readFileSync(after, "utf8"));
for (const group of ["drafts", "settings"]) {
  assert.deepEqual(comparisons[group], { preserved: 0, missing: 1, changed: 1 });
}
'@ | & $node --input-type=module - "$PSScriptRoot/velora-library-proof.mjs" $scratch
    if ($LASTEXITCODE -ne 0) { throw 'Library proof missed a revision or continuity change.' }
    Write-Host 'Reopened library checks cover draft revisions and continuity notes.'

    $testProfile = Join-Path $scratch 'profile'
    $db = Join-Path $testProfile 'library/v1/library.sqlite3'
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($db))
    Set-Content -LiteralPath $db -Value 'Injected corrupt SQLite database' -Encoding utf8
    $badPackage = Join-Path $scratch 'bad-package.json'
    Set-Content -LiteralPath $badPackage -Value '{}' -Encoding utf8
    $backupFunction = (Get-Command Save-DeliveryBackup).ScriptBlock
    foreach ($failure in 'browser', 'package', 'backup') {
        & {
            $evidence = Join-Path $scratch $failure
            $install = Join-Path $evidence 'existing'
            $null = [IO.Directory]::CreateDirectory($install)
            $identity = [guid]::NewGuid().ToString('N')
            $application = [pscustomobject]@{ identifier = "com.example.test.r$identity"; executable = "velora-test-$identity.exe" }
            $old = Join-Path $install $application.executable
            Set-Content -LiteralPath $old -Value 'Old binary sentinel'
            $oldHash = (Get-FileHash -LiteralPath $old).Hash
            $dbHash = (Get-FileHash -LiteralPath $db).Hash
            $steps = [Collections.Generic.List[string]]::new()

            function Invoke-DeliveryBrowser($Run) {
                $steps.Add('browser')
                if ($failure -eq 'browser') {
                    Invoke-DeliveryStep $Run.Node @('-e', 'process.exit(7)') (Join-Path $Run.Evidence 'browser-failure.log')
                }
                [pscustomobject]@{ Tests = 3; Entry = $entry }
            }
            function New-DeliveryPackage($Run, $Browser) {
                $steps.Add('package')
                if ($Browser.Entry -cne $entry) { throw 'The right browser run did not reach packaging.' }
                if ($failure -eq 'package') {
                    & "$PSScriptRoot/velora-install.ps1" -Installer $old -PackageReceipt $badPackage -Node $Run.Node -VerifyOnly
                }
                [pscustomobject]@{ Verified = [pscustomobject]@{ application = $application } }
            }
            function Save-DeliveryBackup($Run, $Profile, $Executable) {
                $steps.Add('backup')
                & $backupFunction $Run $testProfile $Executable
            }
            function Install-DeliveryCandidate($Run, $Candidate, $Backup) {
                $steps.Add('install')
                Set-Content -LiteralPath $old -Value 'Installer reached'
            }
            function Start-DeliveryApplication { $steps.Add('launch') }

            $expectedSteps = @{ browser = 'browser'; package = 'browser,package'; backup = 'browser,package,backup' }
            $expectedError = @{ browser = 'Command failed \(7\)'; package = 'Windows package verification failed'; backup = 'backup.log' }
            $run = [pscustomobject]@{ Node = $node; Evidence = $evidence; InstallDirectory = $install }
            Assert-Rejected { Invoke-VeloraDelivery $run } $expectedError[$failure]
            if ($failure -eq 'backup' -and (Get-Content -LiteralPath (Join-Path $evidence 'backup.log') -Raw) -notmatch 'file is not a database') {
                throw 'The copied database did not reach the integrity check.'
            }
            if (($steps -join ',') -ne $expectedSteps[$failure] -or
                (Get-FileHash -LiteralPath $old).Hash -ne $oldHash -or (Get-FileHash -LiteralPath $db).Hash -ne $dbHash) {
                throw "The $failure failure reached an overwrite."
            }
            Write-Host "The $failure failure left the old application and library intact."
        }
    }

    $install = Join-Path $scratch 'late-change'
    $null = [IO.Directory]::CreateDirectory($install)
    $identity = [guid]::NewGuid().ToString('N')
    $application = [pscustomobject]@{ identifier = "com.example.test.r$identity"; executable = "velora-test-$identity.exe" }
    $old = Join-Path $install $application.executable
    $config = Join-Path $install 'studio-config.json'
    Set-Content -LiteralPath $old -Value 'Old binary sentinel'
    Set-Content -LiteralPath $config -Value '{}'
    $oldHash = (Get-FileHash -LiteralPath $old).Hash
    $files = @(
        foreach ($path in $old, $config) {
            [pscustomobject]@{ Original = $path; Sha256 = (Get-FileHash -LiteralPath $path).Hash }
        }
    )
    function Test-VerifiedInstaller {
        Set-Content -LiteralPath $config -Value '{"changed":true}'
        $global:LASTEXITCODE = 0
        @{ installer = $badPackage; installerSha256 = (Get-FileHash -LiteralPath $badPackage).Hash; application = $application } |
            ConvertTo-Json
    }
    function Start-Process { throw 'The installer was unexpectedly started.' }
    Assert-Rejected {
        $argsForInstall = @{
            Installer = $badPackage; PackageReceipt = $badPackage; InstallDirectory = $install
            Node = 'Test-VerifiedInstaller'; BackupFiles = $files
        }
        & "$PSScriptRoot/velora-install.ps1" @argsForInstall
    } 'changed after backup'
    if ((Get-FileHash -LiteralPath $old).Hash -ne $oldHash) { throw 'The stale backup reached an overwrite.' }
    Write-Host 'A change during the final package check blocked installation.'
} finally {
    $resolved = (Resolve-Path -LiteralPath $scratch).ProviderPath
    if ([IO.Path]::GetDirectoryName($resolved) -ne (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\') -or
        [IO.Path]::GetFileName($resolved) -notmatch '^velora-delivery-test-[a-f0-9]{32}$') {
        throw "Unexpected test directory at $resolved"
    }
    Remove-Item -LiteralPath $resolved -Force -Recurse
}
