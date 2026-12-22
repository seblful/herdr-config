#!/usr/bin/env node
// Keeps the Herdr app's mods, layouts and keys in this repo and copies them to and from the
// live Herdr home. Run with no arguments for help.
import { isAbsolute, join, posix, relative } from "node:path";
import { parseArgs } from "node:util";
import { exists, listEntries, listFiles } from "./lib/files.mjs";
import { BACKUPS, HERDR_HOME, SOURCE } from "./lib/paths.mjs";
import { OWN_FILES, refuseReason, unitOf } from "./lib/rules.mjs";
import { installed, markReviewed, outdated, readBase, writeBase } from "./lib/state.mjs";
import { checkMods, herdrVersion, installPackages, packageFolders } from "./lib/steps.mjs";
import { apply, compare, describe, explain, matched, plan, trackedUnits } from "./lib/sync.mjs";

const HELP = `Usage: node scripts/herdr.mjs <command> [options]   (or: npm run <command>)

  status               what differs between the repo and the Herdr home, which side changed since
                       they last matched, and clones whose original changed in Herdr
  deploy [--prune]     repo -> Herdr home; installs npm packages mods need, checks mods.
                       --prune also deletes files in tracked mods that the repo lacks
  capture              Herdr home -> repo, for everything the repo tracks
  add <path>...        start tracking something from the Herdr home:
                       mods/<name>, layouts/<name>.json, themes/<name>, keys.json, settings.json
  check                herdr-app check every tracked mod
  reviewed <path>...   note that a clone was compared with Herdr's current original, so status
                       is quiet about it until Herdr changes the original again

  --dry-run            show what deploy, capture or add would do, change nothing

Herdr home: ${HERDR_HOME}  (HERDR_APP_HOME picks another)`;

const stamp = (what) => join(BACKUPS, `${new Date().toISOString().replace(/[:.]/g, "-")}-${what}`);
const say = (...lines) => console.log(lines.flat(Infinity).join("\n"));

/** Herdr's own shipped mods, layouts and the layouts' themes: replaced on every start, so not worth tracking. */
async function shipped() {
  return new Set(Object.keys(await installed()).flatMap((n) => {
    const layout = n.startsWith("layout:") ? n.slice(7) : null;
    return layout ? [`layouts/${layout}.json`, `themes/${layout}.json`] : [`mods/${n}`];
  }));
}

/** Remember every file that matches now, so the next status can tell which side changed. */
async function remember(units) {
  await writeBase(await matched(SOURCE, HERDR_HOME, units, await readBase()));
}

/** The files a copy would replace or delete although `side` changed them since the last match. */
async function overruled(changes, units, side) {
  const lost = new Set((await compare(SOURCE, HERDR_HOME, units, await readBase()))
    .filter((d) => d[side] !== null && (d.changed === side || d.changed === "both")).map((d) => d.rel));
  return changes.filter((c) => lost.has(c.rel)).map((c) => `    ${c.rel}`);
}

/** A path as a unit relative to the Herdr home: accepts "mods\\x", "./mods/x/", or an absolute path. */
function toUnit(arg) {
  const rel = posix.normalize((isAbsolute(arg) ? relative(HERDR_HOME, arg) : arg).replace(/\\/g, "/")).replace(/\/$/, "");
  if (rel === "." || rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${arg} is not inside the Herdr home (${HERDR_HOME})`);
  const unit = unitOf(rel);
  if (unit !== rel) throw new Error(`${arg}: track the whole ${unit}, not a file inside it`);
  return unit;
}

async function status() {
  const units = await trackedUnits(SOURCE);
  const lines = (await compare(SOURCE, HERDR_HOME, units, await readBase())).map(explain);
  await remember(units);
  const tracked = new Set(units), ship = await shipped();
  const candidates = [];
  for (const dir of ["mods", "layouts", "themes"]) candidates.push(...(await listEntries(HERDR_HOME, dir)));
  for (const name of OWN_FILES) if (await exists(join(HERDR_HOME, name))) candidates.push(name);
  const untracked = candidates.filter((u) => !tracked.has(u) && !ship.has(u) && !refuseReason(u)
    && (!u.startsWith("layouts/") || u.endsWith(".json")));
  say(`Tracking ${units.length} units, Herdr home ${HERDR_HOME}`, "");
  say(lines.length ? ["Differences:", ...lines] : "Repo and Herdr home match.");
  if (untracked.length) say("", "Yours but not tracked (npm run add -- <path>):", untracked.map((u) => `  ${u}`));
  const old = await outdated(units);
  if (old.length) say("", "Herdr's original isn't the one these clones were last compared with. Merge what's useful, then npm run reviewed -- <path>:",
    old.map((o) => `  ${o.unit}   (${o.origin}: ${o.files.join(", ")}; last compared with ${o.version ? `Herdr ${o.version}` : "none"})`));
}

async function deploy({ prune, dryRun }) {
  if (!(await exists(HERDR_HOME))) throw new Error(`No Herdr home at ${HERDR_HOME}: open Herdr once first`);
  const units = await trackedUnits(SOURCE);
  const { changes } = await plan(SOURCE, HERDR_HOME, units);
  const kept = prune ? [] : changes.filter((c) => c.action === "delete");
  const todo = prune ? changes : changes.filter((c) => c.action !== "delete");
  say(todo.length ? [`${dryRun ? "Would deploy" : "Deploying"} to ${HERDR_HOME}:`, describe(todo)] : "Herdr home already matches the repo.");
  if (kept.length) say("Only in the Herdr home, kept (deploy --prune deletes them):", kept.map((c) => `    ${c.rel}`));
  const lost = await overruled(todo, units, "home");
  if (lost.length) say("! Changed in the Herdr home since the last sync and never captured; the repo's version replaces it:", lost);
  if (!dryRun && todo.length) {
    const backups = stamp("deploy");
    await apply(todo, SOURCE, HERDR_HOME, backups);
    if (todo.some((c) => c.action !== "add")) say(`Replaced files backed up in ${backups}`);
  }
  const pkgLines = await installPackages(HERDR_HOME, await packageFolders(SOURCE, units), todo.map((c) => c.rel), { dryRun });
  if (pkgLines.length) say("Packages:", pkgLines);
  if (dryRun) return;
  await remember(units);
  const { lines, failed } = checkMods(HERDR_HOME, units);
  say("Checks:", lines);
  const layouts = todo.filter((c) => c.action === "add" && c.rel.startsWith("layouts/")).map((c) => c.rel.slice(8, -5));
  if (layouts.length) say("", "To use a layout: herdr-app do layout.switch '{\"name\":\"" + layouts[0] + "\"}'   (ctrl-shift-l cycles them)");
  if (failed) process.exitCode = 1;
}

async function capture({ dryRun }) {
  const units = await trackedUnits(SOURCE);
  const { changes, missing } = await plan(HERDR_HOME, SOURCE, units);
  if (missing.length) say("Not in the Herdr home, left as is in the repo:", missing.map((u) => `    ${u}`));
  if (!changes.length) return say("Repo already matches the Herdr home.");
  say(`${dryRun ? "Would capture" : "Capturing"} from ${HERDR_HOME}:`, describe(changes));
  const lost = await overruled(changes, units, "repo");
  if (lost.length) say("! Changed in the repo since the last sync and never deployed; the Herdr home's version replaces it:", lost);
  if (dryRun) return;
  await apply(changes, HERDR_HOME, SOURCE, stamp("capture"));
  await remember(units);
  say("", "Review with git diff, then commit.");
}

async function add(args, { dryRun }) {
  if (!args.length) throw new Error("add needs a path, e.g. npm run add -- mods/win98");
  const tracked = new Set(await trackedUnits(SOURCE)), ship = await shipped();
  for (const arg of args) {
    let unit;
    try { unit = toUnit(arg); } catch (e) { say(`  skipped ${e.message}`); continue; }
    const reason = refuseReason(unit);
    if (reason) { say(`  skipped ${unit}: ${reason}`); continue; }
    if (tracked.has(unit)) { say(`  already tracked: ${unit} (use capture to update it)`); continue; }
    const files = await listFiles(HERDR_HOME, unit);
    if (!files.length) { say(`  skipped ${unit}: not found in ${HERDR_HOME}`); continue; }
    if (!unit.includes("/") && files[0] !== unit) { say(`  skipped ${unit}: a whole folder; name one thing in it, e.g. ${unit}/<name>`); continue; }
    if (ship.has(unit)) { say(`  skipped ${unit}: Herdr's own, replaced on every start; clone it and track the clone`); continue; }
    const { changes } = await plan(HERDR_HOME, SOURCE, [unit]);
    say(`${dryRun ? "Would add" : "Added"} ${unit} (${files.length} file${files.length === 1 ? "" : "s"})`);
    if (!dryRun) await apply(changes, HERDR_HOME, SOURCE, stamp("add"));
  }
  if (!dryRun) await remember(await trackedUnits(SOURCE));
}

async function reviewed(args) {
  if (!args.length) throw new Error("reviewed needs a path, e.g. npm run reviewed -- mods/tabs-fp");
  const tracked = new Set(await trackedUnits(SOURCE)), version = herdrVersion();
  for (const arg of args) {
    const unit = toUnit(arg);
    const origin = tracked.has(unit) ? await markReviewed(unit, version) : null;
    say(origin ? `  ${unit}: compared with ${origin}${version ? ` of Herdr ${version}` : ""}` : `  skipped ${unit}: not a tracked clone of something Herdr ships`);
  }
}

async function check() {
  const { lines, failed } = checkMods(HERDR_HOME, await trackedUnits(SOURCE));
  say(lines);
  if (failed) process.exitCode = 1;
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { prune: { type: "boolean" }, "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" } },
});
const [command, ...rest] = positionals;
const opts = { prune: values.prune, dryRun: values["dry-run"] };
const commands = { status, deploy: () => deploy(opts), capture: () => capture(opts), add: () => add(rest, opts), check, reviewed: () => reviewed(rest) };

if (values.help || !commands[command]) {
  say(HELP);
  if (command && !values.help) process.exitCode = 2;
} else {
  await commands[command]().catch((e) => { console.error(`error: ${e.message}`); process.exitCode = 1; });
}
