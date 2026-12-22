// A stand-in for the Herdr app, so the mods' own classes run under Node: `world` is what the app would report,
// commands run for real, and drawing yields plain objects a test can search.
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";

/** What the fake app shows and has been asked: tests set the first four and read the rest. */
export const world = {
  spaces: [], panes: [], focused: null, layout: null, platform: process.platform === "win32" ? "windows" : "linux", active: true,
  calls: [], watches: [], env: {},
};

/** Point the focused pane at a folder, as a `cd` or a click on another pane would. */
export function focus(cwd) {
  world.spaces = [{ id: "s1", active: true, machine: null, folder: cwd, tabs: [] }];
  world.panes = [{ pane: "p1", tab: "t1", cwd }];
  world.focused = { pane: "p1", cwd };
}

/** Tell every watch on a folder that a file in it changed. */
export function touch(root) {
  for (const w of world.watches.filter((w) => w.root === root && w.open)) w.settle([`${root}/changed`]);
}

const herdr = {
  spaces: () => world.spaces, panes: () => world.panes, focused: () => world.focused, layout: () => world.layout,
  window: () => ({ platform: world.platform, active: world.active, visible: true }),
  settings: () => ({ zoom: 1, font_size: 14 }), theme: () => ({}), keys: () => [], shared: () => null, props: () => null,
  home: () => "/home/u", appHome: () => "/app", checking: () => false,
  run: () => null, openOverlay: () => "o1", closeOverlay: () => null, nextCommand: () => new Promise(() => {}),
  exec: (cmd, args = [], opts = {}) => new Promise((resolve, reject) => {
    world.calls.push([cmd, ...args]);
    execFile(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...world.env }, encoding: "utf8", maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      if (err && typeof err.code !== "number") reject(err);
      else resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  }),
  readTextFile: (path) => fs.readFile(path, "utf8").catch(() => null),
  writeTextFile: (path, text) => fs.writeFile(path, text),
  watchFolder: (root) => {
    const w = { root, open: true };
    const promise = new Promise((resolve) => { w.settle = (paths) => { w.open = false; resolve(paths); }; });
    world.watches.push(w);
    return Object.assign(promise, { cancel: () => w.settle([]) });
  },
};

/** An element that takes any builder call and keeps its children and texts. */
function element(name) {
  const node = { name, kids: [] };
  const self = new Proxy(node, {
    get(_t, key) {
      if (key in node) return node[key];
      if (typeof key === "symbol" || key === "then") return undefined;
      if (key === "child") return (c) => { node.kids.push(c); return self; };
      if (key === "children") return (cs) => { node.kids.push(...cs); return self; };
      if (key === "when") return (yes, then) => (yes ? then(self) : self);
      return () => self;
    },
  });
  return self;
}

/** Every text drawn in an element, in order. */
export function texts(el) {
  if (typeof el === "string") return [el];
  return (el?.kids ?? []).flatMap(texts);
}

class Input {
  constructor() { this.text = ""; this.on_ = {}; }
  static new() { return new this(); }
  on(event, fn) { (this.on_[event] ??= []).push(fn); }
  value() { return this.text; }
  set_value(text) { this.text = text; }
  type(text) { this.text = text; for (const fn of this.on_.change ?? []) fn({}, cx); }
  focus() {} release() {}
}
const drawn = (name) => Object.assign(() => element(name), { new: () => element(name), markdown: () => element(name), vertical: () => element(name) });
const kit = { View: class {}, div: drawn("div"), svg: drawn("svg"), image: drawn("image") };
const base = {
  InputState: Input, EditorState: Input, ScrollHandle: { new: () => ({ scroll_to_item() {} }) },
  v_flex: drawn("v_flex"), h_flex: drawn("h_flex"), Editor: drawn("Editor"), TextView: drawn("TextView"), Input: drawn("Input"), Scrollbar: drawn("Scrollbar"),
  v_virtual_list: drawn("v_virtual_list"),
};

const MODULES = { herdr, "gpui-kit": kit, "gpui-base": base };
globalThis[Symbol.for("herdr-config.test")] = MODULES;
globalThis.localStorage = { getItem: () => null, setItem() {} };
registerHooks({
  resolve: (name, context, next) => (name in MODULES ? { url: `stand-in:${name}`, shortCircuit: true } : next(name, context)),
  load(url, context, next) {
    if (!url.startsWith("stand-in:")) return next(url, context);
    const name = url.slice("stand-in:".length);
    const source = `const m = globalThis[Symbol.for("herdr-config.test")][${JSON.stringify(name)}];\n`
      + Object.keys(MODULES[name]).map((k) => `export const ${k} = m.${k};`).join("\n");
    return { format: "module", source, shortCircuit: true };
  },
});

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The `cx` a mod gets. Timers are kept, not run: a test calls `tick()` when it wants one. */
export const cx = {
  timers: [],
  spawn(work) {
    let done = false;
    Promise.resolve(work(cx)).finally(() => { done = true; });
    return { is_done: () => done };
  },
  sleep: wait, notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
  timer: { every: (_ms, fn) => cx.timers.push(fn) },
};
export const tick = () => { for (const fn of cx.timers) fn(cx); };

/** Wait until `test()` holds; fails after 15 seconds. */
export async function until(test, what) {
  for (const end = Date.now() + 15000; Date.now() < end; await wait(10)) if (await test()) return;
  throw new Error(`never happened: ${what}`);
}

/** A mod's view, started. */
export async function start(mod) {
  const { default: Mod } = await import(`../../home/mods/${mod}/main.js`);
  const view = new Mod();
  view.init(null, cx);
  return view;
}

/** The sh a script runs with: on Windows the one of the Git for Windows in use. */
export const SHELL = process.platform !== "win32" ? "sh"
  : execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim().replace(/\\/g, "/").replace(/\/[^/]+\/libexec\/git-core$/, "/bin/sh.exe");
