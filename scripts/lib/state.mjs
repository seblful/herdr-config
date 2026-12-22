// What the tool remembers between runs: the last match with each Herdr home, and what clones were compared with.
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { exists } from "./files.mjs";
import { FORKS, HERDR_HOME, SOURCE, STATE } from "./paths.mjs";

const readJson = async (file) => ((await exists(file)) ? JSON.parse(await readFile(file, "utf8")) : {});
const writeJson = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n");

/** File hashes from the last time the repo and this Herdr home matched: { rel: hash }. */
export const readBase = async () => (await readJson(STATE))[HERDR_HOME] ?? {};
export const writeBase = async (base) => writeJson(STATE, { ...(await readJson(STATE)), [HERDR_HOME]: base });

/** Herdr's own mods and layouts with their files' hashes, by the name installed.json gives them ("tabs", "layout:main"). */
export const installed = () => readJson(join(HERDR_HOME, "installed.json"));

/** The name installed.json gives what a unit was cloned from, or null when it's no clone. */
async function originOf(unit) {
  const layout = unit.startsWith("layouts/");
  if (!layout && !unit.startsWith("mods/")) return null;
  const { cloned_from: from } = await readJson(join(SOURCE, layout ? unit : `${unit}/mod.json`));
  return from ? (layout ? `layout:${from.name}` : from.name) : null;
}

/** Clones whose original in this Herdr isn't the one they were last compared with: [{ unit, origin, files, version }]. */
export async function outdated(units) {
  const now = await installed(), seen = await readJson(FORKS), out = [];
  for (const unit of units) {
    const origin = await originOf(unit);
    if (!origin || !now[origin]) continue;   // no clone, or Herdr no longer ships the original
    const was = seen[unit]?.files ?? {};
    const files = [...new Set([...Object.keys(was), ...Object.keys(now[origin])])].filter((f) => was[f] !== now[origin][f]);
    if (files.length) out.push({ unit, origin, files, version: seen[unit]?.version ?? null });
  }
  return out;
}

/** Note that a clone was compared with the original this Herdr ships. Returns its name, or null when it's no clone. */
export async function markReviewed(unit, version) {
  const origin = await originOf(unit), files = origin && (await installed())[origin];
  if (!files) return null;
  const all = { ...(await readJson(FORKS)), [unit]: { version, files } };
  await writeJson(FORKS, Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1))));
  return origin;
}
