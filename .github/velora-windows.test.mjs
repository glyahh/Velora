import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { frontendDigest } from "./velora-frontend.mjs";
import { checkBundledExecutable, verifyEmbedded, verifyInstallPackage } from "./velora-windows.mjs";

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
    check: "velora-windows-package-v1",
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

test("a legacy receipt cannot authorize an install", t => {
  const { installer, receipt, result } = fixture(t);
  writeFileSync(receipt, JSON.stringify({ installer: result.installer }));
  assert.throws(() => verifyInstallPackage(receipt, installer), /verified Windows package receipt is required/);
});

test("the installer selected for an upgrade must match its verified package", t => {
  const { directory, installer, receipt, result } = fixture(t);
  writeFileSync(receipt, JSON.stringify(result));
  const otherInstaller = join(directory, "other-setup.exe");
  writeFileSync(otherInstaller, "a different installer");
  assert.throws(() => verifyInstallPackage(receipt, otherInstaller), /Installer differs/);
  writeFileSync(installer, "modified after packaging");
  assert.throws(() => verifyInstallPackage(receipt, installer), /Installer differs/);
});

test("a package for another application cannot authorize this profile's upgrade", t => {
  const { installer, receipt, result } = fixture(t);
  result.application = { identifier: "com.example.delivery", executable: "example.exe" };
  writeFileSync(receipt, JSON.stringify(result));
  assert.throws(() => verifyInstallPackage(receipt, installer), /different Windows application/);
});

test("the embedded verifier cannot be replaced with an ordinary executable", t => {
  const { directory, installer, receipt, frontend, result } = fixture(t);
  assert.throws(() => verifyEmbedded(installer, directory), /no embedded frontend verifier/);
  writeFileSync(receipt, JSON.stringify(result));
  assert.throws(() => verifyInstallPackage(receipt, installer), /no embedded frontend verifier/);
  // A modification of the staged frontend is rejected before any executable is run.
  writeFileSync(frontend, "<title>Changed after packaging</title>");
  assert.throws(() => verifyInstallPackage(receipt, installer), /Verified frontend differs/);
});

test("bundling may only change the Tauri NSIS marker", () => {
  const compiled = Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_UNK assets");
  checkBundledExecutable(compiled, Buffer.from(compiled));
  checkBundledExecutable(compiled, Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_NSS assets"));
  checkBundledExecutable(Buffer.from("program\0UNK\0assets"), Buffer.from("program\0NSS\0assets"));
  assert.throws(() => checkBundledExecutable(compiled, Buffer.from("program __TAURI_BUNDLE_TYPE_VAR_NSS asSetS")),
    /changed the executable beyond/);
});
