import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { frontendDigest } from "./velora-frontend.mjs";
import { checkBundledExecutable, verifyEmbedded, verifyInstallPackage, windowsVersionTemplate } from "./velora-windows.mjs";

test("numeric build revisions appear in Windows labels without changing installer comparison", () => {
  const source = [
    'VIAddVersionKey "FileVersion" "${VERSION}"',
    'VIAddVersionKey "ProductVersion" "${VERSION}"',
    'WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"',
    'nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion',
  ].join("\n");
  const output = windowsVersionTemplate(source);
  assert.equal(output.match(/VERSIONWITHBUILD/g)?.length, 3);
  assert.equal(windowsVersionTemplate("\uFEFF" + source), output);
  assert.ok(output.endsWith('SemverCompare "${VERSION}" $ExistingVersion'));
  assert.throws(() => windowsVersionTemplate(source.replace("FileVersion", "FileLabel")), /FileVersion/);
});

function fixture(t) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "velora-package-check-"));
  t.after(() => scratch.remove());
  const installer = join(scratch.path, "installer.exe");
  const receipt = join(scratch.path, "package-receipt.json");
  const directory = join(scratch.path, "frontend");
  mkdirSync(directory);
  const frontend = join(directory, "index.html");
  writeFileSync(frontend, "<title>Accepted frontend</title>");
  writeFileSync(installer, "installer checked at packaging time");
  const sha256 = createHash("sha256").update("installer checked at packaging time").digest("hex");
  const result = {
    check: "velora-windows-package-v2",
    application: { identifier: "com.personal-design-studio.desktop", executable: "personal-design-studio.exe" },
    installer: { path: installer, sha256 },
    executable: { path: installer, sha256 },
    frontend: { directory, digest: frontendDigest(directory) },
  };
  return { directory, installer, receipt, frontend, result };
}

test("packaging stops before staging local gallery media, including inline imports", async t => {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "velora-media-"));
  t.after(() => scratch.remove());
  const scripts = join(scratch.path, ".github");
  const gallery = join(scratch.path, "src/features/gallery");
  const evidence = join(scratch.path, "package");
  mkdirSync(scripts);
  mkdirSync(join(gallery, "taste/media"), { recursive: true });
  for (const name of ["velora-windows.mjs", "velora-frontend.mjs"]) {
    copyFileSync(new URL(name, import.meta.url), join(scripts, name));
  }
  const { packageWindows } = await import(pathToFileURL(join(scripts, "velora-windows.mjs")).href);
  const run = () => packageWindows({ evidence, verifyInput() { throw Error("reached input check"); } });
  writeFileSync(join(gallery, "horizon.webp"), "reviewed");
  await assert.rejects(run(), /reached input check/);
  writeFileSync(join(gallery, "taste/media/0.mp3"), "local");
  await assert.rejects(run(), /Unreviewed gallery media/);
  assert.equal(existsSync(evidence), false);
});

test("a Git-clean checkout with ignored private artwork cannot issue a public receipt", async t => {
  const scratch = mkdtempDisposableSync(join(tmpdir(), "velora-public-"));
  t.after(() => scratch.remove());
  const git = (...args) => execFileSync("git", args, { cwd: scratch.path, windowsHide: true });
  mkdirSync(join(scratch.path, ".github"));
  const file = join(scratch.path, ".github", "velora-frontend.mjs");
  copyFileSync(new URL("velora-frontend.mjs", import.meta.url), file);
  const { publicSourceTree } = await import(pathToFileURL(file).href);
  git("init", "--quiet");
  writeFileSync(join(scratch.path, ".gitignore"), "*.jpg\n");
  git("add", ".");
  git("-c","user.name=Test","-c","user.email=test@example.org","-c","commit.gpgSign=false","commit","--quiet","-m","fixture");
  assert.match(publicSourceTree(), /^[a-f0-9]{40}$/);
  const folder = join(scratch.path, "src/features/gallery");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "agent-board.jpg"), "private");
  assert.throws(publicSourceTree, /private artwork/i);
});

test("a legacy receipt without a verified NSIS payload cannot authorize an install", async t => {
  const { installer, receipt, result } = fixture(t);
  writeFileSync(receipt, JSON.stringify({ ...result, check: "velora-windows-package-v1" }));
  await assert.rejects(() => verifyInstallPackage(receipt, installer), /verified Windows package receipt is required/);
});

test("the installer selected for an upgrade must match its verified package", async t => {
  const { directory, installer, receipt, result } = fixture(t);
  writeFileSync(receipt, JSON.stringify(result));
  const otherInstaller = join(directory, "other-setup.exe");
  writeFileSync(otherInstaller, "a different installer");
  await assert.rejects(() => verifyInstallPackage(receipt, otherInstaller), /Installer differs/);
  writeFileSync(installer, "modified after packaging");
  await assert.rejects(() => verifyInstallPackage(receipt, installer), /Installer differs/);
});

test("a package for another application cannot authorize this profile's upgrade", async t => {
  const { installer, receipt, result } = fixture(t);
  result.application = { identifier: "com.example.delivery", executable: "example.exe" };
  writeFileSync(receipt, JSON.stringify(result));
  await assert.rejects(() => verifyInstallPackage(receipt, installer), /different Windows application/);
});

test("a matching checksum alone cannot authorize a non-NSIS file", async t => {
  const { directory, installer, receipt, frontend, result } = fixture(t);
  assert.throws(() => verifyEmbedded(installer, directory), /no embedded frontend verifier/);
  writeFileSync(receipt, JSON.stringify(result));
  await assert.rejects(() => verifyInstallPackage(receipt, installer), /NSIS/);
  // A modification of the staged frontend is rejected before any executable is run.
  writeFileSync(frontend, "<title>Changed after packaging</title>");
  await assert.rejects(() => verifyInstallPackage(receipt, installer), /Verified frontend differs/);
});

test("bundling may only change the Tauri NSIS marker", () => {
  const compiled = Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_UNK assets");
  assert.throws(() => checkBundledExecutable(compiled, Buffer.from(compiled)));
  checkBundledExecutable(compiled, Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_NSS assets"));
  assert.throws(() => checkBundledExecutable(Buffer.from("program\0UNK\0assets"), Buffer.from("program\0NSS\0assets")));
  assert.throws(() => checkBundledExecutable(compiled, Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_MSI assets")));
  assert.throws(() => checkBundledExecutable(compiled, Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_NSS asSetS")),
    /changed the executable beyond/);
});

if (process.env.VELORA_PACKAGE_RECEIPT) {
  test("real NSIS extraction rejects a receipt pointing at a different build output", async t => {
    const receipt = process.env.VELORA_PACKAGE_RECEIPT;
    const result = JSON.parse(readFileSync(receipt, "utf8"));
    const verified = await verifyInstallPackage(receipt, result.installer.path);
    assert.equal(verified.executableSha256, result.executable.sha256);
    const scratch = mkdtempDisposableSync(join(tmpdir(), "velora-wrong-payload-"));
    t.after(() => scratch.remove());
    const bytes = readFileSync(result.executable.path);
    const marker = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_NSS");
    const original = Buffer.from(bytes);
    // The executable also contains a literal NSS string in its bundle type lookup.
    for (let offset = bytes.indexOf(marker); ; offset = bytes.indexOf(marker, offset + 1)) {
      assert.notEqual(offset, -1, "No Tauri marker reproduces the compiled binary");
      original.write("UNK", offset + marker.length - 3);
      if (createHash("sha256").update(original).digest("hex") === result.compiledSha256) break;
      original.write("NSS", offset + marker.length - 3);
    }
    const wrong = join(scratch.path, "compiled.exe");
    writeFileSync(wrong, original);
    const stale = join(scratch.path, "stale.json");
    result.executable = { path: wrong, sha256: result.compiledSha256 };
    writeFileSync(stale, JSON.stringify(result));
    await assert.rejects(verifyInstallPackage(stale, result.installer.path), /NSIS payload differs/);
  });
}
