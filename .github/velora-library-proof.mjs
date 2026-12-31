import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const digest = value => createHash("sha256").update(value).digest("hex");
const values = (rows, key, data) => Object.fromEntries(Array.from(rows, row => [row[key], digest(row[data])]));
const categories = ["assets", "drafts", "settings", "originals", "packages"];

function readJson(value, category) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("Unreadable " + category);
  }
}

function capture(database) {
  const db = new DatabaseSync(database, { readOnly: true, timeout: 5000 });
  try {
    db.exec("PRAGMA query_only=ON; BEGIN;");
    assert(db.prepare("PRAGMA quick_check").all().every(row => row.quick_check === "ok"),
      "SQLite did not report an intact library");
    const assets = Object.create(null);
    const packageKeys = new Set();
    let assetCount = 0;
    let trashed = 0;
    for (const { id, body } of db.prepare("SELECT id, body FROM records ORDER BY id").iterate()) {
      const item = readJson(body, "library record");
      assert(item?.id === id && typeof item.name === "string", "Unreadable library record");
      assets[id] = digest(body);
      if (item.trashed) trashed++;
      else assetCount++;
      if (item.versionKey != null) packageKeys.add(item.versionKey);
    }
    const drafts = Object.create(null);
    let draftCount = 0;
    let draftVersions = 0;
    const draftRows = db.prepare(
      `SELECT key, value FROM settings
       WHERE key IN ('draft','brief:draft','revision:draft')
          OR key GLOB 'draft:*' OR key GLOB 'brief:draft:*' OR key GLOB 'revision:draft:*'
       ORDER BY key`,
    ).iterate();
    for (const { key, value } of draftRows) {
      drafts[key] = digest(value);
      if (key.startsWith("brief:") || key.startsWith("revision:") || !value.trim()) continue;
      const draft = readJson(value, "draft");
      assert(Array.isArray(draft?.versions) &&
        draft.versions.every(version => typeof version?.id === "string" && typeof version.html === "string"),
      "Unreadable draft versions");
      draftCount++;
      draftVersions += draft.versions.length;
    }
    const settings = db.prepare(
      `SELECT key, value FROM settings
       WHERE key IN ('agent','examples','taste','composer','entryArtworkRemoved','galleryView','syncControlV2')
          OR key GLOB 'nativeCredential:*' OR key GLOB 'continuity:*'
       ORDER BY key`,
    ).all();
    const syncRow = settings.find(row => row.key === "syncControlV2");
    const sync = syncRow && readJson(syncRow.value, "sync settings");
    // The running sync engine can update status fields as soon as the app starts.
    if (syncRow) syncRow.value = JSON.stringify({ enabled: sync?.enabled, binding: sync?.binding });
    const originals = values(db.prepare("SELECT id, data FROM originals ORDER BY id").iterate(), "id", "data");
    const packages = Object.fromEntries([...packageKeys].sort().map(key => {
      assert(typeof key === "string" && /^[a-f0-9]{64}$/.test(key), "Invalid library package key");
      const hash = digest(readFileSync(join(dirname(database), "packs", key)));
      assert.equal(hash, key, "Damaged library package");
      return [key, hash];
    }));
    return {
      summary: {
        assets: assetCount,
        trashed,
        originals: Object.keys(originals).length,
        drafts: draftCount,
        draftVersions,
        settings: settings.length,
        packages: packageKeys.size,
      },
      assets,
      drafts,
      settings: values(settings, "key", "value"),
      originals,
      packages,
    };
  } finally {
    db.close();
  }
}

const [database, output, baseline] = process.argv.slice(2);
assert(database && output, "Pass a library database, an output path, and optionally a backup receipt");
const snapshot = capture(database);
if (baseline) {
  const original = JSON.parse(readFileSync(baseline, "utf8"));
  const comparisons = Object.fromEntries(categories.map(name => {
    const counts = { preserved: 0, missing: 0, changed: 0 };
    for (const [key, value] of Object.entries(original[name])) {
      if (!Object.hasOwn(snapshot[name], key)) counts.missing++;
      else if (snapshot[name][key] !== value) counts.changed++;
      else counts.preserved++;
    }
    return [name, counts];
  }));
  writeFileSync(output, JSON.stringify({ summary: snapshot.summary, comparisons }, null, 2), { flag: "wx" });
  if (Object.values(comparisons).some(value => value.missing || value.changed)) {
    process.exitCode = 2;
  }
} else {
  writeFileSync(output, JSON.stringify(snapshot, null, 2), { flag: "wx" });
}
