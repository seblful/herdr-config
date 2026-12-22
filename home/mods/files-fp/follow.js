// Following the focused folder: which one it is, when to read it again, and one `git status` for everyone.
// The same file in changes-fp, files-fp and tabs-fp: Herdr refuses imports from another mod's folder.
import { spaces, panes, focused, exec, layout, window, watchFolder } from "herdr";
import { READ, STATUS, filtersOff } from "./guard.js";

/** The folder the panels show: the focused pane's, else its space's; and the machine it's on. */
export function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

/** Whether the window is in front. Always, during `herdr-app check`, which has none. */
export const inFront = () => { const w = window(); return !w || (w.active !== false && w.visible !== false); };

/** Whether a mod's block can be seen in the layout: true, false, or null when the layout doesn't have it. */
function seen(node, mod) {
  if (!node) return null;
  if (node.content?.mod === mod) return !node.hidden;
  const front = node.type === "stack" ? node.active ?? node.children?.[0]?.id : null;
  let found = null;
  for (const child of node.children ?? []) {
    const s = seen(child, mod);
    if (s !== null) found = Boolean(found) || (s && !node.hidden && (front === null || child.id === front));
  }
  return found;
}

/** Whether the person can see a mod's panel: a copy keeps running while hidden, and needn't read anything then. */
export const shown = (mod) => inFront() && seen(layout(), mod) !== false;

/**
 * When to read a folder again: soon after a change, else every `every` ms, and not while nobody can see it. A read
 * that took long is followed by a rest five times as long (a minute at most), so a huge repository isn't read
 * nonstop; a burst of changes is read once a second.
 */
export class Pace {
  constructor(every = 10000) { this.every = every; this.changes = 1; this.read = 0; this.restUntil = 0; this.pollAt = 0; this.was = true; }
  /** Something changed. */
  changed() { this.changes++; }
  get stale() { return this.changes !== this.read; }
  /** Whether it's time for a read, asked every now and then with whether the panel can be seen. */
  due(now, visible) {
    if (visible && !this.was) this.restUntil = 0;   // back in view: what changed meanwhile shows at once
    this.was = visible;
    return visible && ((this.stale && now >= this.restUntil) || now >= this.pollAt);
  }
  /** A read begins: it covers every change so far, and none after. */
  began() { this.read = this.changes; }
  /** A read ended, failed ones too; `took` is how long git needed. */
  ended(now, took = 0) {
    const rest = took < 500 ? 1000 : Math.min(60000, 5 * took);
    this.restUntil = now + rest; this.pollAt = now + Math.max(this.every, rest);
  }
}

/** Watches one local folder at a time; starting on another, or stopping, lets go of the one before. */
export class Watcher {
  constructor() { this.now = null; }
  start(root, cx, onChange) {
    if (this.now?.root === root) return;
    this.stop();
    const me = this.now = { root, pending: null };
    cx.spawn(async (cx) => {
      try {
        while (this.now === me) {
          me.pending = watchFolder(root);
          const paths = await me.pending;
          if (this.now === me && paths.length) onChange(cx);
        }
      } catch { if (this.now === me) this.now = null; }   // can't be watched (too many folders): the timer goes on
    });
  }
  stop() {
    const was = this.now;
    this.now = null;
    was?.pending?.cancel();
  }
}

const GIT_MS = 20000;
const ROOT_MS = 30000;   // how long a folder's repository is remembered
// Every mod runs in one VM: what one of them read is there for the others.
const kept = (what) => (globalThis[Symbol.for(`herdr-config.${what}.v1`)] ??= new Map());

/** The repository a folder is in: { root, prefix } (the folder's path in it, "" or "src/"), or null. */
export async function repoOf(cwd, on, again = false) {
  const roots = kept("roots"), key = JSON.stringify([on, cwd]), known = roots.get(key);
  if (known && !again && Date.now() - known.at < ROOT_MS) return known.repo;
  const r = await exec("git", [...READ, "rev-parse", "--show-toplevel", "--show-prefix"], { cwd, on, timeout: GIT_MS });
  roots.delete(key);
  if (r.code !== 0) return null;   // not remembered: `git init` shows on the next read
  const [root, prefix = ""] = r.stdout.split(/\r?\n/), repo = { root, prefix };
  for (const [k, v] of roots) if (Date.now() - v.at >= ROOT_MS) roots.delete(k);
  roots.set(key, { at: Date.now(), repo });
  return repo;
}

/**
 * `git status` of a repository, from its root: one that another panel started at `since` or later is used as it
 * is, else a new one runs. Returns { result, error, off, started, took } (`off`: the arguments that switch off the
 * folder's filters, for the reads that follow), or null once `alive()` is false.
 */
export async function repoStatus(cx, root, on, since, alive) {
  const scans = kept("status"), key = JSON.stringify([on, root]);
  for (const [k, s] of scans) if (s.ended && Date.now() - s.ended > 60000) scans.delete(k);
  while (alive()) {
    let scan = scans.get(key);
    if (scan?.ended && scan.started >= since) return scan;
    // A scan runs in the copy that started it and dies with it.
    const gone = scan && (scan.ended || scan.task.is_done() || Date.now() - scan.asked > 3 * GIT_MS);
    if (!scan || gone) scans.set(key, (scan = scanNow(cx, root, on)));
    do await cx.sleep(25); while (alive() && !scan.ended && !scan.task.is_done());
  }
  return null;
}

function scanNow(cx, root, on) {
  const scan = { asked: Date.now(), started: 0, ended: 0, took: 0, result: null, error: null, off: [] };
  scan.task = cx.spawn(async (cx) => {
    await cx.sleep(25);   // both panels hear of a change at once: the second one joins
    scan.started = Date.now();
    try {
      scan.off = await filtersOff(exec, root, on, GIT_MS);
      scan.result = await exec("git", [...READ, ...scan.off, ...STATUS], { cwd: root, on, timeout: GIT_MS });
    } catch (e) { scan.error = e; }
    finally { scan.ended = Date.now(); scan.took = scan.ended - scan.started; }
  });
  return scan;
}
