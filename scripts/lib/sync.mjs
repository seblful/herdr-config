// Plans and applies copies between two trees, one unit (a mod folder, a layout file) at a time.
import { join } from "node:path";
import { backup, copyFile, hashFile, listFiles, removeFile } from "./files.mjs";
import { unitOf } from "./rules.mjs";

/** The units the repo tracks: "keys.json", "layouts/main-fp.json", "mods/files-fp", ... */
export async function trackedUnits(source) {
  return [...new Set((await listFiles(source)).map(unitOf))].sort();
}

/**
 * What it takes to make `to` match `from` for the given units:
 * [{ rel, action: "add" | "update" | "delete" }], plus the units `from` lacks.
 */
export async function plan(from, to, units) {
  const changes = [], missing = [];
  for (const unit of units) {
    const want = await listFiles(from, unit);
    if (!want.length) { missing.push(unit); continue; }
    const have = new Set(await listFiles(to, unit));
    for (const rel of want) {
      if (!have.has(rel)) changes.push({ rel, action: "add" });
      else if ((await hashFile(join(from, rel), rel)) !== (await hashFile(join(to, rel), rel))) changes.push({ rel, action: "update" });
      have.delete(rel);
    }
    for (const rel of have) changes.push({ rel, action: "delete" });
  }
  return { changes, missing };
}

/**
 * Every file of the units that isn't the same on both sides, and which side changed since they last matched:
 * [{ rel, repo, home, changed: "repo" | "home" | "both" | "unknown", gone }]. `repo` and `home` are hashes, null
 * where the file is missing; `base` holds the hashes from the last match; `gone` says the home has nothing of the
 * file's unit. File times can't tell: a git pull makes every file it touches look new.
 */
export async function compare(source, homeDir, units, base) {
  const out = [];
  for (const unit of units) {
    const there = await listFiles(homeDir, unit), rels = new Set([...(await listFiles(source, unit)), ...there]);
    for (const rel of [...rels].sort()) {
      const [repo, home] = await Promise.all([hashFile(join(source, rel), rel), hashFile(join(homeDir, rel), rel)]);
      if (repo === home) continue;
      const was = base[rel] ?? null;
      // Never matched here: a file on one side only is new there, one on both sides could be older on either.
      const changed = was === null && repo !== null && home !== null ? "unknown"
        : repo === was ? "home" : home === was ? "repo" : "both";
      out.push({ rel, repo, home, changed, gone: !there.length });
    }
  }
  return out;
}

/** `base` brought up to date: files that match now are recorded, files gone from both sides forgotten. */
export async function matched(source, homeDir, units, base) {
  const next = {};
  for (const [rel, hash] of Object.entries(base)) {
    if ((await hashFile(join(source, rel), rel)) ?? (await hashFile(join(homeDir, rel), rel))) next[rel] = hash;
  }
  for (const unit of units) {
    for (const rel of await listFiles(source, unit)) {
      const repo = await hashFile(join(source, rel), rel);
      if (repo === (await hashFile(join(homeDir, rel), rel))) next[rel] = repo;
    }
  }
  return next;
}

/** Apply a plan, backing up every file it replaces or deletes under backupRoot. */
export async function apply(changes, from, to, backupRoot) {
  for (const { rel, action } of changes) {
    if (action !== "add") await backup(join(to, rel), backupRoot, rel);
    if (action === "delete") await removeFile(to, rel);
    else await copyFile(join(from, rel), join(to, rel), rel);
  }
}

const MARK = { add: "+", update: "~", delete: "-" };

/** One line per change: "+ mods/x/main.js". */
export const describe = (changes) => changes.map(({ rel, action }) => `  ${MARK[action]} ${rel}`);

/** One line per file that differs: which side changed, and what brings the other in line. */
export function explain({ rel, repo, home, changed, gone }) {
  const line = (what, then) => `  ${what.padEnd(16)} ${rel}   (${then})`;
  if (repo === null) {
    return changed === "home" ? line("only in home", "new there: capture adds it")
      : changed === "repo" ? line("only in home", "deleted in the repo: deploy --prune deletes it, capture brings it back")
      : line("CONFLICT", "deleted in the repo, changed in home: capture keeps it, deploy --prune deletes it");
  }
  if (home === null) {
    return changed === "repo" ? line("only in repo", "new there: deploy adds it")
      : gone ? line("only in repo", "deleted in home: deploy brings it back, git rm here stops tracking it")
      : changed === "home" ? line("only in repo", "deleted in home: capture deletes it, deploy brings it back")
      : line("CONFLICT", "deleted in home, changed in the repo: deploy keeps it, capture deletes it");
  }
  return changed === "home" ? line("home changed", "capture")
    : changed === "repo" ? line("repo changed", "deploy")
    : changed === "both" ? line("CONFLICT", "changed on both sides: merge by hand, then deploy or capture")
    : line("differs", "never matched on this machine: compare the two before choosing");
}
