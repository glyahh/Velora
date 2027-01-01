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
const packageCheck = "velora-windows-package-v2";
const json = file => JSON.parse(readFileSync(file, "utf8"));
const sha256 = file => createHash("sha256").update(readFileSync(file)).digest("hex");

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

async function readNsisExecutable(installer, name) {
  // Extract only the application, into an empty in-memory filesystem. Reject duplicate names.
  const { default: SevenZip } = await import("7z-wasm");
  const archive = await SevenZip({ print() {}, printErr() {} });
  const fs = archive.FS;
  fs.writeFile("/setup.exe", installer);
  fs.mkdir("/payload");
  fs.chdir("/payload");
  // Emscripten also sets the host exit code. Propagate failure through the assertion.
  const previous = process.exitCode;
  try {
    assert.equal(archive.callMain(["e", "-tNsis", "-aou", "/setup.exe", name]), 0, "NSIS extraction failed");
  } finally {
    process.exitCode = previous;
  }
  assert.deepEqual(fs.readdir(".").filter(file => file !== "." && file !== ".."), [name],
    "Expected exactly one NSIS application executable");
  return Buffer.from(fs.readFile(name));
}

export async function verifyInstallPackage(receiptPath, installerPath) {
  const receipt = json(receiptPath);
  assert.equal(receipt.check, packageCheck, "A verified Windows package receipt is required");
  const application = windowsApplication(json(join(root, "src-tauri/tauri.conf.json")));
  assert.deepEqual(receipt.application, application,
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
  const payload = await readNsisExecutable(readFileSync(installer), application.executable);
  assert(payload.equals(readFileSync(receipt.executable.path)), "NSIS payload differs from the verified executable");
  assert.deepEqual(verifyEmbedded(receipt.executable.path, receipt.frontend.directory), receipt.embedded,
    "Embedded frontend verification differs from the package receipt");
  checkInputs();
  checkInstaller();
  return { installer, installerSha256: receipt.installer.sha256, executableSha256: receipt.executable.sha256, application };
}

export function checkBundledExecutable(compiled, bundled) {
  const marker = Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK");
  const start = compiled.indexOf(marker);
  const end = start + marker.length;
  assert(
    start >= 0 && compiled.lastIndexOf(marker) === start &&
      compiled.subarray(0, end - 3).equals(bundled.subarray(0, end - 3)) &&
      bundled.subarray(end - 3, end).equals(Buffer.from("NSS")) &&
      compiled.subarray(end).equals(bundled.subarray(end)),
    "Bundling changed the executable beyond its Tauri NSIS marker",
  );
}

export function windowsVersionTemplate(script) {
  for (const field of ["FileVersion", "ProductVersion", "DisplayVersion"]) {
    const key = '"' + field + '" "${VERSION}"';
    assert.equal(script.split(key).length, 2, "Expected one NSIS " + field + " field");
    script = script.replace(key, '"' + field + '" "${VERSIONWITHBUILD}"');
  }
  // The Tauri template writer adds its own UTF-8 BOM.
  return script.replace(/^\uFEFF/, "");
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
  const version = nativeConfig.version;
  const displayVersion = version.replace(/\+(\d+)$/, ".$1");
  const bundle = () => run(["bundle", "--target", target, "--features", "tauri/custom-protocol", "--bundles", "nsis", "--config", config]);
  bundle();
  await check();
  if (displayVersion !== version) {
    // Use Tauri's generated template and keep SemVer intact for installer logic.
    const generated = join(release, "nsis", "x64", "installer.nsi");
    const template = join(evidence, "windows-version.nsi");
    const script = readFileSync(generated, "utf8");
    writeFileSync(template, windowsVersionTemplate(script), { flag: "wx" });
    const override = frontendOverride(directory);
    override.bundle = { windows: { nsis: { template } } };
    writeFileSync(config, JSON.stringify(override));
    bundle();
    await check();
  }
  const nsis = join(release, "bundle", "nsis");
  const installers = readdirSync(nsis).filter(name => name.endsWith(`_${version}_x64-setup.exe`));
  assert.equal(installers.length, 1, "Expected exactly one NSIS release candidate");
  const installer = join(nsis, installers[0]);
  // Tauri restores the build output after writing the NSIS marker to the packaged copy.
  const setup = readFileSync(installer);
  const installerSha256 = createHash("sha256").update(setup).digest("hex");
  const bundled = await readNsisExecutable(setup, application.executable);
  checkBundledExecutable(compiled, bundled);
  const payload = join(evidence, "payload", application.executable);
  mkdirSync(dirname(payload));
  writeFileSync(payload, bundled, { flag: "wx" });
  const executableSha256 = createHash("sha256").update(bundled).digest("hex");
  assert.deepEqual(verifyEmbedded(payload, directory), embedded, "NSIS payload differs from the verified frontend");
  await check();
  assert.equal(sha256(payload), executableSha256, "NSIS payload changed during verification");
  assert.equal(sha256(installer), installerSha256, "Installer changed during verification");
  const receipt = {
    check: packageCheck,
    application,
    frontend: { ...approved, directory },
    embedded,
    compiledSha256: createHash("sha256").update(compiled).digest("hex"),
    executable: { path: payload, sha256: executableSha256 },
    installer: { path: installer, sha256: installerSha256 },
    version: displayVersion,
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
    console.log(JSON.stringify(await verifyInstallPackage(proof, output)));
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
