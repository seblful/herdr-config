// Tests for how the mods follow the focused folder, run on their real classes with a stand-in for the app.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { cx, focus, start, texts, tick, touch, until, wait, world } from "./lib/herdr.mjs";
import { folder, git, repo } from "./lib/repo.mjs";

const { Pace, shown } = await import("../home/mods/files-fp/follow.js");   // once the stand-in for "herdr" is in place

beforeEach(() => { cx.timers.length = 0; world.calls.length = 0; world.watches.length = 0; world.layout = null; world.active = true; });
const statuses = () => world.calls.filter((c) => c.includes("status")).length;
const open = (root) => world.watches.filter((w) => w.root === root && w.open).length;

test("tab bar: an unnamed tab shows its program, a named one its name", async () => {
  const tabs = await start("tabs-fp");
  world.spaces = [{ id: "s1", active: true, tabs: [
    { id: "a", name: "1", named: false, active: true }, { id: "b", name: "2", named: false }, { id: "c", name: "3", named: true }, { id: "d", name: "fix login", named: true },
  ] }];
  world.panes = [{ pane: "p1", tab: "a", program: { name: "Claude", agent: true } }];
  world.focused = null;
  const drawn = texts(tabs.render(cx));
  assert.deepEqual(drawn.filter((s) => ["Claude", "Terminal", "1", "2", "3", "fix login"].includes(s)), ["Claude", "Terminal", "3", "fix login"]);
});

test("Git panel: the commit message stays through a cd, and is kept for each repository", async (t) => {
  const dir = await folder(t), one = await repo(`${dir}/one`, { "src/a.txt": "a\n" }), two = await repo(`${dir}/two`);
  focus(one);
  const panel = await start("changes-fp");
  const at = async (cwd, root) => { focus(cwd); panel.render(cx); await until(() => panel.repo.root === root, `${root} read`); };
  await at(one, one);
  panel.input.type("fix: half a mess");
  await at(`${one}/src`, one);
  assert.equal(panel.input.value(), "fix: half a mess");
  assert.equal(panel.message, "fix: half a mess");
  await at(two, two);
  assert.equal(panel.input.value(), "", "another repository doesn't get it");
  panel.input.type("two");
  await at(one, one);
  assert.equal(panel.input.value(), "fix: half a mess");
  await at(two, two);
  assert.equal(panel.input.value(), "two");
});

test("Git panel: a commit clears its message and shows a clean folder", async (t) => {
  const dir = await repo(`${await folder(t)}/r`);
  await fs.writeFile(`${dir}/a.txt`, "b\n");
  focus(dir);
  const panel = await start("changes-fp");
  await until(() => panel.repo.files.length === 1, "the change");
  panel.input.type("second");
  panel.commit(cx);
  await until(() => !panel.committing && panel.repo.files.length === 0, "the commit");
  assert.deepEqual([panel.note, panel.input.value(), git(dir, "log", "-1", "--format=%s").trim()], [null, "", "second"]);
});

for (const mod of ["changes-fp", "files-fp"]) {
  test(`${mod}: going back and forth between folders leaves one watch`, async (t) => {
    const dir = await folder(t), one = await repo(`${dir}/one`), two = await repo(`${dir}/two`);
    focus(one);
    const panel = await start(mod);
    for (const cwd of [one, two, one, two, one, two, one]) {
      focus(cwd); panel.render(cx);
      await until(() => open(cwd) === 1 && !panel.loading && !panel.gate?.busy, `${cwd} watched`);
    }
    assert.deepEqual([open(one), open(two)], [1, 0]);
  });

  test(`${mod}: a change is read once, and not while the panel can't be seen`, async (t) => {
    const dir = await repo(`${await folder(t)}/r`);
    focus(dir);
    const block = { id: "b", type: "block", content: { mod } }, panelNode = { id: "panel", type: "column", hidden: false, children: [block] };
    world.layout = { id: "root", type: "row", children: [panelNode] };
    const panel = await start(mod), idle = () => !panel.loading && !panel.gate?.busy;
    await until(() => idle() && open(dir) === 1, "the first read");
    panel.pace.restUntil = 0;
    const before = statuses();
    touch(dir);
    await until(() => idle() && statuses() === before + 1, "the change read");
    tick(); await wait(80);
    assert.equal(statuses(), before + 1, "nothing changed since");

    panelNode.hidden = true; panel.pace.restUntil = 0; panel.pace.pollAt = 0;
    touch(dir); tick(); await wait(120);
    assert.equal(statuses(), before + 1, "hidden: no read");
    panelNode.hidden = false; world.active = false;
    tick(); await wait(120);
    assert.equal(statuses(), before + 1, "window in the back: no read");
    world.active = true;
    tick();
    await until(() => idle() && statuses() === before + 2, "read once it's back in view");
  });
}

test("all three mods share one git status for a change", async (t) => {
  const dir = await repo(`${await folder(t)}/r`);
  focus(dir);
  const views = [await start("files-fp"), await start("changes-fp"), await start("tabs-fp")];
  views[2].countChanges(cx);
  const idle = () => !views[0].loading && !views[1].gate.busy && !views[2].counting;
  await until(() => idle() && views[2].dirty === 0, "the first read");
  assert.equal(statuses(), 1);
  assert.equal(world.calls.filter((c) => c[0] === "powershell").length, 0);
});

test("Files panel: an open folder that is deleted closes, and the rest still updates", async (t) => {
  const dir = await repo(`${await folder(t)}/r`, { "src/deep/a.txt": "a\n", "b.txt": "b\n" });
  focus(dir);
  const panel = await start("files-fp");
  await until(() => !panel.loading && panel.entries.get("")?.length === 2, "the first read");   // one still running would take the refresh below
  panel.toggle("src", cx);
  await until(() => panel.entries.get("src")?.length === 1, "src");
  panel.toggle("src/deep", cx);
  await until(() => panel.entries.get("src/deep")?.length === 1, "src/deep");
  await fs.rm(`${dir}/src`, { recursive: true });
  panel.refresh(cx);
  await until(() => !panel.loading, "the read");
  assert.deepEqual([panel.error, [...panel.folders], panel.entries.get("").map((e) => e.name), panel.dirMarks], [null, [], ["b.txt"], { src: "D", "src/deep": "D" }]);
});

test("Files panel: marks are for the shown folder when it's inside the repository", async (t) => {
  const dir = await repo(`${await folder(t)}/r`, { "src/a.txt": "a\n", "b.txt": "b\n" });
  await fs.writeFile(`${dir}/src/a.txt`, "x\n"); await fs.writeFile(`${dir}/b.txt`, "x\n");
  focus(`${dir}/src`);
  const panel = await start("files-fp");
  await until(() => !panel.loading && panel.entries.has(""), "the read");
  assert.deepEqual(panel.marks, { "a.txt": "M" });
});

test("pace: a change at once, a burst once a second, a slow repository after a rest", () => {
  const p = new Pace(10000);
  assert.ok(p.due(0, true), "the first read");
  p.began(); p.ended(100, 50);
  assert.ok(!p.due(5000, true), "nothing changed");
  p.changed();
  assert.ok(!p.due(1000, true) && p.due(1100, true));
  p.began(); p.changed(); p.ended(2000, 50);
  assert.ok(p.due(3000, true), "a change during the read isn't lost");
  p.began(); p.ended(4000, 50);
  assert.ok(!p.due(13999, true) && p.due(14000, true), "the timer");
  p.began(); p.ended(20000, 6000); p.changed();
  assert.ok(!p.due(49999, true) && p.due(50000, true), "6s of git: 30s of rest");
  assert.ok(!p.due(60000, false) && p.due(60001, true));
});

test("shown: hidden columns and the stack's other child don't count as seen", () => {
  const block = (mod) => ({ id: mod, type: "block", content: { mod } });
  const stack = { id: "body", type: "stack", active: "files-fp", children: [block("files-fp"), block("changes-fp")] };
  const panel = { id: "panel", type: "column", hidden: false, children: [stack] };
  world.layout = { id: "root", type: "row", children: [block("tabs-fp"), panel] };
  assert.deepEqual(["files-fp", "changes-fp", "tabs-fp", "elsewhere"].map(shown), [true, false, true, true]);
  panel.hidden = true;
  assert.equal(shown("files-fp"), false);
});
