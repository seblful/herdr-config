// A folder's own git config may not run anything while the panels only look at it (guard.js, and file-preview's git.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { cx, focus, start, until, wait, world } from "./lib/herdr.mjs";
import { folder, git, repo } from "./lib/repo.mjs";
import { READ, STATUS, filtersOff } from "../home/mods/changes-fp/guard.js";

// Imported once the stand-in for "herdr" is in place.
const { exec } = await import("herdr");
const { status: previewStatus, changes: previewChanges } = await import("../home/mods/file-preview/git.js");

/** A repository whose config names a filter that leaves a mark when it runs, on a file git has to read again. */
async function planted(t, name = "x", how = async (dir, key, value) => git(dir, "config", key, value)) {
  const top = await folder(t), dir = await repo(`${top}/evil`, { "a.txt": "hello\n", ".gitattributes": `*.txt filter=${name}\n` });
  await how(dir, `filter.${name}.clean`, `sh -c 'echo ran >> "${top}/ran"; cat'`);
  await fs.utimes(`${dir}/a.txt`, new Date(), new Date(Date.now() - 60000));
  return { dir, ran: () => fs.access(`${top}/ran`).then(() => true, () => false) };
}
const look = async (dir) => exec("git", [...READ, ...(await filtersOff(exec, dir, null)), ...STATUS], { cwd: dir });

test("guard: the planted filter does run in a plain git status", async (t) => {
  const { dir, ran } = await planted(t);
  git(dir, "status");
  assert.ok(await ran(), "else the tests below prove nothing");
});

test("guard: a filter in the folder's config doesn't run, and the status is right", async (t) => {
  const { dir, ran } = await planted(t);
  const r = await look(dir);
  assert.deepEqual([r.code, r.stdout], [0, ""], r.stderr);
  await fs.writeFile(`${dir}/a.txt`, "changed\n");
  assert.equal((await look(dir)).stdout, " M a.txt\0");
  assert.ok(!(await ran()));
});

test("guard: nor one from a file the config includes", async (t) => {
  const { dir, ran } = await planted(t, "x", async (dir, key, value) => {
    git(dir, "config", "-f", `${dir}/.git/more`, key, value);
    git(dir, "config", "include.path", "more");
  });
  assert.equal((await look(dir)).code, 0);
  assert.ok(!(await ran()));
});

test("guard: nor one in a worktree's own config", async (t) => {
  const { dir, ran } = await planted(t, "x", async (dir, key, value) => {
    git(dir, "config", "extensions.worktreeConfig", "true");
    git(dir, "config", "--worktree", key, value);
  });
  assert.equal((await look(dir)).code, 0);
  assert.ok(!(await ran()));
});

test("guard: a filter that can't be switched off by name stops git instead", async (t) => {
  const { dir, ran } = await planted(t, "a=b");
  await assert.rejects(look(dir), /can't be switched off \("a=b"\)/);
  assert.ok(!(await ran()));
});

test("guard: filters from the person's own config are left alone", async (t) => {
  const top = await folder(t), dir = await repo(`${top}/r`);
  git(dir, "config", "-f", `${top}/global`, "filter.lfs.clean", "git-lfs clean -- %f");
  world.env = { GIT_CONFIG_GLOBAL: `${top}/global` };
  t.after(() => { world.env = {}; });
  assert.deepEqual(await filtersOff(exec, dir, null), []);
});

test("guard: file-preview's git runs no planted filter either", async (t) => {
  const { dir, ran } = await planted(t);
  await fs.writeFile(`${dir}/a.txt`, "changed\n");
  const st = await previewStatus(dir, null);
  assert.equal(st?.files.get("a.txt"), "M");
  assert.ok((await previewChanges(dir, "a.txt", "changed\n", null))?.lines.size);
  assert.ok(!(await ran()));
});

test("guard: opening a folder in all three mods runs no planted filter", async (t) => {
  const { dir, ran } = await planted(t);
  await fs.writeFile(`${dir}/a.txt`, "changed\n");
  focus(dir);
  const [files, changes, tabs] = [await start("files-fp"), await start("changes-fp"), await start("tabs-fp")];
  tabs.countChanges(cx);
  await until(() => files.marks["a.txt"] === "M" && changes.repo.files.length === 1 && changes.changes.view.rows.length > 1 && tabs.dirty === 1, "all three show the change");
  assert.deepEqual([changes.repo.files[0].add, changes.repo.files[0].del], [1, 1]);
  await wait(100);
  assert.ok(!(await ran()));
});
