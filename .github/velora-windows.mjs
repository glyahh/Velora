import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { copyFrontend, frontendDigest, frontendOverride, publicSourceTree, unreviewedGalleryMedia } from "./velora-frontend.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const target = "x86_64-pc-windows-msvc";
const embeddedCheck = "velora-embedded-frontend-v1";
const packageCheck = "velora-windows-package-v1";
const json = file => JSON.parse(readFileSync(file, "utf8"));
const sha256 = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const productionApplication = { identifier: "com.personal-design-studio.desktop", executable: "personal-design-studio.exe" };

function windowsApplication(config) {
  const { identifier, mainBinaryName = "personal-design-studio" } = config;
  assert(typeof identifier === "string" && /^[a-z\d][a-z\d.-]*$/i.test(identifier), "Invalid application identifier");
  assert(typeof mainBinaryName === "string" && /^[a-z\d][a-z\d_-]*$/i.test(mainBinaryName), "Invalid Windows executable name");
  return { identifier, executable: mainBinaryName + ".exe" };
}

export function verifyEmbedded(executable, directory) {
  // Older binaries ignore the flag and may return success through the single-instance handler.
  const bytes = readFileSync(executable);
  assert(bytes.includes(Buffer.from(embeddedCheck)), "Executable has no embedded frontend verifier");
  const scratch = mkdtempDisposableSync(join(tmpdir(), "velora-embedded-check-"));
  try {
    // NSIS patches the candidate after this check. Run an identical copy to keep it unlocked.
    const copy = join(scratch.path, "velora-frontend-probe.exe");
    writeFileSync(copy, bytes, { flag: "wx" });
    const output = execFileSync(copy, ["--verify-frontend-assets", realpathSync(directory)], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
    });
    const proof = JSON.parse(output);
    assert(proof.check === embeddedCheck && Number.isSafeInteger(proof.files) && proof.files > 0,
      "Executable did not confirm the embedded frontend");
    return proof;
  } finally {
    scratch.remove();
  }
}

export function verifyInstallPackage(receiptPath, installerPath) {
  const receipt = json(receiptPath);
  assert.equal(receipt.check, packageCheck, "A verified Windows package receipt is required");
  const application = windowsApplication(json(join(root, "src-tauri/tauri.conf.json")));
  assert.deepEqual(receipt.application ?? productionApplication, application,
    "The package was built for a different Windows application");
  const installer = realpathSync(installerPath);
  const checkInstaller = () =>
    assert.equal(sha256(installer), receipt.installer.sha256, "Installer differs from the verified Windows package");
  const checkInputs = () => {
    assert.equal(sha256(receipt.executable.path), receipt.executable.sha256, "Candidate executable differs from the package receipt");
    assert.equal(frontendDigest(receipt.frontend.directory), receipt.frontend.digest, "Verified frontend differs from the package receipt");
  };
  checkInstaller();
  checkInputs();
  assert.deepEqual(verifyEmbedded(receipt.executable.path, receipt.frontend.directory), receipt.embedded,
    "Embedded frontend verification differs from the package receipt");
  checkInputs();
  checkInstaller();
  return { installer, installerSha256: receipt.installer.sha256, executableSha256: receipt.executable.sha256, application };
}

export function checkBundledExecutable(compiled, bundled) {
  if (compiled.equals(bundled)) return;
  // Tauri 2.9 resolves the marker through the PE section and replaces three bytes.
  assert.equal(compiled.length, bundled.length, "Bundling changed the executable size");
  const marker = compiled.findIndex((byte, offset) => byte !== bundled[offset]);
  assert(
    compiled.subarray(marker, marker + 3).equals(Buffer.from("UNK")) &&
      bundled.subarray(marker, marker + 3).equals(Buffer.from("NSS")) &&
      compiled.subarray(marker + 3).equals(bundled.subarray(marker + 3)),
    "Bundling changed the executable beyond its Tauri NSIS marker",
  );
}

export async function packageWindows({ approved, evidence, verifyInput, cache }) {
  const gallery = "src/features/gallery";
  const localMedia = readdirSync(join(root, gallery), { recursive: true })
    .map(name => gallery + "/" + name.replaceAll("\\", "/"))
    .find(name => unreviewedGalleryMedia.test(name));
  assert(!localMedia, "Unreviewed gallery media cannot enter the installer: " + localMedia);
  await verifyInput();
  mkdirSync(dirname(evidence), { recursive: true });
  mkdirSync(evidence);
  const directory = join(evidence, "frontend");
  copyFrontend(approved, directory);

  const native = join(evidence, "src-tauri");
  mkdirSync(native);
  for (const name of ["Cargo.toml", "Cargo.lock", "build.rs", "shortcuts.nsh", "src", "icons", "capabilities", "THIRD_PARTY_NOTICES.md"]) {
    cpSync(join(root, "src-tauri", name), join(native, name), { recursive: true, force: false, errorOnExist: true });
  }
  const nativeConfig = json(join(root, "src-tauri/tauri.conf.json"));
  const application = windowsApplication(nativeConfig);
  nativeConfig.build.frontendDist = "../frontend";
  writeFileSync(join(native, "tauri.conf.json"), JSON.stringify(nativeConfig), { flag: "wx" });

  const config = join(evidence, "tauri-build.json");
  writeFileSync(config, JSON.stringify(frontendOverride(directory)), { flag: "wx" });

  const targetDir = join(evidence, "target");
  const cli = join(root, "node_modules/@tauri-apps/cli/tauri.js");
  const env = { ...process.env, CARGO_TARGET_DIR: targetDir };
  delete env.TAURI_CONFIG;
  if (cache) env.CARGO_BUILD_BUILD_DIR = cache;
  const run = args => execFileSync(process.execPath, [cli, ...args], {
    cwd: root, env: { ...env, CI: "true" }, windowsHide: true, stdio: "inherit",
  });
  const check = async () => {
    await verifyInput();
    assert.equal(frontendDigest(directory), approved.digest, "Frontend changed during packaging");
  };

  execFileSync("cargo", [
    "build", "--release", "--locked", "--target", target,
    "--features", "tauri/custom-protocol", "--manifest-path", join(native, "Cargo.toml"),
  ], { cwd: evidence, env, windowsHide: true, stdio: "inherit" });
  await check();
  const release = join(targetDir, target, "release");
  const executable = join(release, application.executable);
  const compiled = readFileSync(executable);
  // Detach Cargo's output from any hard link into its intermediate cache.
  const detached = join(release, "candidate.tmp");
  writeFileSync(detached, compiled, { flag: "wx" });
  renameSync(detached, executable);
  const embedded = verifyEmbedded(executable, directory);
  assert(readFileSync(executable).equals(compiled), "Executable changed during frontend verification");
  run(["bundle", "--target", target, "--features", "tauri/custom-protocol", "--bundles", "nsis", "--config", config]);
  await check();
  const bundled = readFileSync(executable);
  checkBundledExecutable(compiled, bundled);
  assert.deepEqual(verifyEmbedded(executable, directory), embedded, "Bundled executable differs from the verified frontend");
  const executableSha256 = createHash("sha256").update(bundled).digest("hex");
  assert.equal(sha256(executable), executableSha256, "Bundled executable changed during frontend verification");
  await check();

  const nsis = join(release, "bundle", "nsis");
  const version = json(join(root, "src-tauri/tauri.conf.json")).version;
  const installers = readdirSync(nsis).filter(name => name.endsWith(`_${version}_x64-setup.exe`));
  assert.equal(installers.length, 1, "Expected exactly one NSIS release candidate");
  const installer = join(nsis, installers[0]);
  const receipt = {
    check: packageCheck,
    application,
    frontend: { ...approved, directory },
    embedded,
    executable: { path: executable, sha256: executableSha256 },
    installer: { path: installer, sha256: sha256(installer) },
    version,
  };
  writeFileSync(join(evidence, "package-receipt.json"), JSON.stringify(receipt, null, 2), { flag: "wx" });
  console.log("Verified Windows package:", installer);
  return receipt;
}

export async function packageAcceptedApp(entry, evidence) {
  // The full acceptance suite is maintained with the local Studio tools.
  const { currentAppReceipt } = await import("../.agents/skills/studio-mode/delivery.mjs");
  const proof = await currentAppReceipt(resolve(entry));
  assert(proof, "Pass the current frontend entry from the full browser acceptance run");
  const directory = dirname(proof.entry);
  const digest = frontendDigest(directory);
  const approved = { ...proof, directory, digest };
  const nativeInputs = () => {
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "src-tauri"],
      { cwd: root, encoding: "utf8", windowsHide: true }).split("\0").filter(Boolean);
    const fingerprint = createHash("sha256");
    for (const file of [...new Set(files)].sort()) {
      if (existsSync(join(root, file))) fingerprint.update(file + "\0").update(sha256(join(root, file)));
    }
    return fingerprint.digest("hex");
  };
  const native = nativeInputs();
  const defaultCache = resolve(root, "../toolchain/studio-native-release-target");
  const cache = process.env.CARGO_BUILD_BUILD_DIR || process.env.CARGO_TARGET_DIR ||
    (existsSync(defaultCache) ? defaultCache : undefined);
  return packageWindows({
    approved,
    evidence: resolve(evidence),
    cache: cache && resolve(root, cache),
    verifyInput: async () => {
      assert.deepEqual(await currentAppReceipt(proof.entry), proof, "Browser acceptance changed during packaging");
      assert.equal(frontendDigest(directory), digest, "Accepted frontend changed during packaging");
      assert.equal(nativeInputs(), native, "Native source changed during packaging");
    },
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, proof, output] = process.argv.slice(2);
  if (action === "verify-install") {
    assert(proof && output, "Pass the verified package receipt and the installer path");
    console.log(JSON.stringify(verifyInstallPackage(proof, output)));
  } else if (action === "package-app") {
    assert(proof && output, "Pass the accepted browser entry and a new package directory");
    await packageAcceptedApp(proof, output);
  } else {
    assert(action === "package" && proof && output, "Pass package, the public Edge receipt and a new package directory");
    const approved = json(proof);
    assert.equal(approved.check, "edge-smoke");
    const verifyInput = () => {
      assert.equal(publicSourceTree(), approved.source, "Public source tree changed after the Edge check");
      assert.equal(frontendDigest(approved.directory), approved.digest, "Public frontend changed after the Edge check");
    };
    await packageWindows({ approved, evidence: resolve(output), verifyInput });
  }
}
