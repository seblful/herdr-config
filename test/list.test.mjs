// Tests for listing folders (home/mods/files-fp/list.js), run through a real sh.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { SHELL } from "./lib/herdr.mjs";
import { folder } from "./lib/repo.mjs";
import { listScripts, parseLists, PER_FOLDER } from "../home/mods/files-fp/list.js";

const list = (paths) => listScripts(paths).flatMap(({ script, paths: some }) =>
  parseLists(execFileSync(SHELL, ["-c", script], { encoding: "utf8" }), some));
const names = (entries, dir) => entries.filter((e) => e.dir === dir).map((e) => e.name).sort();

test("list: folders and files, hidden ones too, .git left out", async (t) => {
  const dir = await folder(t);
  for (const d of ["src", ".github", ".git", "empty"]) await fs.mkdir(`${dir}/${d}`);
  for (const f of ["a.txt", ".env.example", "src/in.js"]) await fs.writeFile(`${dir}/${f}`, "");
  const [top, src, empty] = list([dir, `${dir}/src`, `${dir}/empty`]);
  assert.deepEqual(names(top, true), [".github", "empty", "src"]);
  assert.deepEqual(names(top, false), [".env.example", "a.txt"]);
  assert.deepEqual(src, [{ name: "in.js", dir: false }]);
  assert.deepEqual(empty, []);
});

test("list: names the shell or Windows could take for something else", async (t) => {
  const dir = await folder(t);
  const odd = ["[id]", "it's", "$HOME", "a b", "Привет", "日本", "‘curly’", "😀", "-n", "%PATH%", "a&b"];
  for (const name of odd) { await fs.mkdir(`${dir}/${name}`); await fs.writeFile(`${dir}/${name}/${name}.txt`, ""); }
  await fs.mkdir(`${dir}/i`);   // what [id] would match as a pattern
  const [top, ...inside] = list([dir, ...odd.map((name) => `${dir}/${name}`)]);
  assert.deepEqual(names(top, true), [...odd, "i"].sort());
  assert.deepEqual(inside.map((l) => l?.map((e) => e.name)), odd.map((name) => [`${name}.txt`]));
});

test("list: a folder that is gone is null and the others still come", async (t) => {
  const dir = await folder(t);
  await fs.mkdir(`${dir}/b`);
  assert.deepEqual(list([`${dir}/gone`, `${dir}/b`, dir]), [null, [], [{ name: "b", dir: true }]]);
});

test("list: a link to a folder is a folder, a dangling one a file", async (t) => {
  const dir = await folder(t);
  await fs.mkdir(`${dir}/real`); await fs.mkdir(`${dir}/lost`);
  await fs.symlink(`${dir}/real`, `${dir}/link`, "junction");
  await fs.symlink(`${dir}/lost`, `${dir}/dangling`, "junction");
  await fs.rmdir(`${dir}/lost`);
  const [top] = list([dir]);
  assert.deepEqual(names(top, true), ["link", "real"]);
  assert.deepEqual(names(top, false), ["dangling"]);
});

test("list: a big folder stops one past the limit, folders first", async (t) => {
  const dir = await folder(t);
  await Promise.all(Array.from({ length: PER_FOLDER + 50 }, (_, i) => fs.writeFile(`${dir}/f${i}`, "")));
  await fs.mkdir(`${dir}/zz`);
  const [top] = list([dir]);
  assert.equal(top.length, PER_FOLDER + 1);
  assert.deepEqual(top[0], { name: "zz", dir: true });
});

test("list: many open folders are split over scripts a command line can hold", () => {
  const paths = Array.from({ length: 900 }, (_, i) => `C:/some/rather/long/path/to/a/project/folder-${i}`);
  const scripts = listScripts(paths);
  assert.ok(scripts.length > 1 && scripts.every((s) => s.script.length < 32000));
  assert.deepEqual(scripts.flatMap((s) => s.paths), paths);
});
