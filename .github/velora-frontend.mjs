import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Vite can inline these imports into JavaScript before the installer sees them.
export const unreviewedGalleryMedia = /^src\/features\/gallery\/(?:taste\/media\/|(?:ice|passage|silk)-1\.jpg$)/i;

export function frontendDigest(directory) {
  const base = realpathSync(directory);
  const hash = createHash("sha256");
  assert(statSync(join(base, "index.html")).isFile(), "Missing frontend HTML");
  function walk(folder) {
    const entries = readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) {
        hash.update(relative(base, file).replaceAll(sep, "/") + "\0");
        hash.update(createHash("sha256").update(readFileSync(file)).digest("hex"));
      } else throw Error("Unexpected frontend asset type: " + file);
    }
  }
  walk(base);
  return hash.digest("hex");
}

export function copyFrontend(approved, destination) {
  assert.equal(frontendDigest(approved.directory), approved.digest, "Accepted frontend was changed");
  cpSync(approved.directory, destination, { recursive: true, force: false, errorOnExist: true });
  assert.equal(frontendDigest(destination), approved.digest, "Copied frontend differs from acceptance");
}

export function frontendOverride(directory) {
  // Tauri's untagged frontendDist treats a Windows drive prefix as a URL scheme.
  const path = relative(join(root, "src-tauri"), directory);
  assert(path && !isAbsolute(path), "Stage the frontend on the same drive as src-tauri");
  return { build: { frontendDist: path.replaceAll(sep, "/"), beforeBuildCommand: null } };
}

export function publicSourceTree() {
  const git = args => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  assert.equal(git(["status", "--porcelain", "--untracked-files=normal"]), "", "Use a clean public checkout");
  // Git status alone cannot see ignored images that Vite's import.meta.glob will embed.
  const inputs = git(["ls-files", "--cached", "--others", "-z", "--", "src"]).split("\0");
  const privateMedia = inputs.find(file => unreviewedGalleryMedia.test(file) ||
    /^src\/(?:components\/studio\/portal\/.*\.(?:png|jpe?g|webp|avif|gif)|features\/gallery\/agent-board\.jpg)$/i.test(file));
  assert(!privateMedia, "Remove private artwork before building a public release: " + privateMedia);
  return git(["rev-parse", "HEAD^{tree}"]);
}
