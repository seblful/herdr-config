// Tests for the sync tool (scripts/), run as a command on a throwaway repo and Herdr home.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { folder } from "./lib/repo.mjs";

const SCRIPTS = fileURLToPath(new URL("../scripts", import.meta.url));

/** A repo that tracks mods/m and keys.json, and a Herdr home that matches it. */
async function setup(t) {
  const dir = await folder(t), repo = `${dir}/repo`, home = `${dir}/home`;
  const put = async (path, text) => { await fs.mkdir(dirname(path), { recursive: true }); await fs.writeFile(path, text); };
  await fs.cp(SCRIPTS, `${repo}/scripts`, { recursive: true });
  await put(`${repo}/package.json`, '{"type":"module"}');
  for (const top of [`${repo}/home`, home]) {
    await put(`${top}/mods/m/main.js`, "one\n"); await put(`${top}/mods/m/mod.json`, '{"cloned_from":{"name":"files","version":"0.1.1"}}\n');
    await put(`${top}/keys.json`, "{}\n");
  }
  await put(`${home}/installed.json`, JSON.stringify({ files: { "main.js": "h1" }, "layout:main": { json: "h2" }, "layout:win98": { json: "h3" } }));
  // Only node on the PATH: herdr-app and npm must not be found, let alone run.
  const run = (...args) => {
    const r = spawnSync(process.execPath, [`${repo}/scripts/herdr.mjs`, ...args], { encoding: "utf8", env: { ...process.env, PATH: "", Path: "", HERDR_APP_HOME: home } });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const read = (path) => fs.readFile(path, "utf8").catch(() => null);
  return { repo: `${repo}/home`, root: repo, home, put, run, read };
}
const lineOf = (out, rel) => out.split("\n").find((l) => l.includes(rel)) ?? "";

test("status: says which side changed, whatever the file times say", async (t) => {
  const { repo, home, put, run } = await setup(t);
  assert.match(run("status").out, /match\./);
  await put(`${home}/mods/m/main.js`, "edited here\n");
  await fs.utimes(`${home}/mods/m/main.js`, new Date(0), new Date(0));   // older than the repo's, as after a git pull
  await put(`${repo}/keys.json`, '{"a":1}\n');
  await fs.utimes(`${repo}/keys.json`, new Date(0), new Date(0));
  const { out } = run("status");
  assert.match(lineOf(out, "mods/m/main.js"), /home changed .*\(capture\)/);
  assert.match(lineOf(out, "keys.json "), /repo changed .*\(deploy\)/);
});

test("status: changed on both sides is a conflict, and deploy and capture say what they replace", async (t) => {
  const { repo, home, put, run, read } = await setup(t);
  run("status");
  await put(`${home}/mods/m/main.js`, "here\n"); await put(`${repo}/mods/m/main.js`, "pulled\n");
  assert.match(lineOf(run("status").out, "mods/m/main.js"), /CONFLICT/);
  assert.match(run("capture", "--dry-run").out, /never deployed[^]*mods\/m\/main\.js/);
  const { out } = run("deploy");
  assert.match(out, /never captured[^]*mods\/m\/main\.js/);
  assert.equal(await read(`${home}/mods/m/main.js`), "pulled\n");
  const kept = (await fs.readdir(join(repo, "../.backups")))[0];
  assert.equal(await read(join(repo, "../.backups", kept, "mods/m/main.js")), "here\n", "the replaced file is backed up");
  assert.match(run("status").out, /match\./);
});

test("status: files on one side only are new or deleted", async (t) => {
  const { repo, home, put, run } = await setup(t);
  run("status");
  await put(`${home}/mods/m/new-here.js`, ""); await put(`${repo}/mods/m/new-there.js`, "");
  await fs.rm(`${repo}/mods/m/main.js`); await fs.rm(`${home}/keys.json`);
  const { out } = run("status");
  assert.match(lineOf(out, "new-here.js"), /only in home .*capture adds it/);
  assert.match(lineOf(out, "new-there.js"), /only in repo .*deploy adds it/);
  assert.match(lineOf(out, "mods/m/main.js"), /only in home .*deleted in the repo: deploy --prune/);
  assert.match(lineOf(out, "keys.json "), /only in repo .*deleted in home: deploy brings it back/);
});

test("status: without a sync to compare with it doesn't guess", async (t) => {
  const { home, put, run } = await setup(t);
  await put(`${home}/mods/m/main.js`, "other\n");
  assert.match(lineOf(run("status").out, "mods/m/main.js"), /never matched on this machine/);
});

test("deploy: keeps files only the home has unless --prune, and ignores CRLF", async (t) => {
  const { home, put, run, read } = await setup(t);
  await put(`${home}/mods/m/extra.js`, "x\n"); await put(`${home}/mods/m/main.js`, "one\r\n");
  assert.match(run("deploy").out, /already matches[^]*extra\.js/);
  assert.equal(await read(`${home}/mods/m/extra.js`), "x\n");
  run("deploy", "--prune");
  assert.equal(await read(`${home}/mods/m/extra.js`), null);
  assert.equal(await read(`${home}/mods/m/main.js`), "one\r\n");
});

test("capture: copies edits and deletions back; --dry-run changes nothing", async (t) => {
  const { repo, home, put, run, read } = await setup(t);
  await put(`${home}/mods/m/main.js`, "two\n"); await fs.rm(`${home}/mods/m/mod.json`);
  run("capture", "--dry-run");
  assert.equal(await read(`${repo}/mods/m/main.js`), "one\n");
  run("capture");
  assert.deepEqual([await read(`${repo}/mods/m/main.js`), await read(`${repo}/mods/m/mod.json`)], ["two\n", null]);
});

test("add: takes one mod, layout or file; not whole folders, Herdr's own, its state or paths outside", async (t) => {
  const { repo, home, put, run, read } = await setup(t);
  for (const p of ["mods/files/main.js", "mods/mine/main.js", "layouts/.state/main.json", "layouts/main.json", "themes/win98.json", "themes/dark.json"]) await put(`${home}/${p}`, "{}\n");
  await put(`${home}/../outside.json`, "{}\n");
  const { out } = run("add", "mods", "mods/..", "mods/files", "layouts/.state", "layouts/main.json", "../outside.json", "installed.json", "./mods/mine/", "themes/dark.json");
  assert.match(out, /Added mods\/mine/); assert.match(out, /Added themes\/dark\.json/);
  assert.equal(out.match(/skipped/g).length, 7, out);
  assert.deepEqual((await fs.readdir(`${repo}/mods`)).sort(), ["m", "mine"]);
  assert.equal(await read(`${repo}/layouts/main.json`), null);
});

test("status: offers what's the person's own, not what Herdr ships", async (t) => {
  const { home, put, run } = await setup(t);
  for (const p of ["mods/files/main.js", "mods/mine/main.js", "themes/win98.json", "themes/dark.json", "settings.json", "window.json"]) await put(`${home}/${p}`, "{}\n");
  const { out } = run("status"), offered = out.slice(out.indexOf("Yours but")).split("\n\n")[0].split("\n").slice(1).map((l) => l.trim());
  assert.deepEqual(offered, ["mods/mine", "themes/dark.json", "settings.json"]);
});

test("status: tells when Herdr changed a clone's original, until it's reviewed", async (t) => {
  const { home, put, run } = await setup(t);
  assert.match(lineOf(run("status").out, "mods/m   (files"), /main\.js; last compared with none/);
  assert.match(run("reviewed", "mods/m").out, /mods\/m: compared with files/);
  assert.ok(!run("status").out.includes("mods/m "));
  await put(`${home}/installed.json`, JSON.stringify({ files: { "main.js": "h9" } }));
  assert.match(run("status").out, /mods\/m   \(files: main\.js/);
  assert.match(run("reviewed", "keys.json").out, /skipped keys\.json/);
});
