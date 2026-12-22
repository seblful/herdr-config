// The Git panel: branches and where each is checked out, uncommitted changes with their diffs, and the history.
// Started as a clone of Herdr's changes mod (0.1.17, with what 0.1.21 fixed). git.js runs git, parse.js reads its
// output, ui.js draws; follow.js says which folder and when to read it, guard.js keeps its git config from running
// anything.
import { View, div } from "gpui-kit";
import { v_flex, InputState } from "gpui-base";
import { spaces, panes, exec, readTextFile, theme, settings, nextCommand, run, openOverlay, home, window, checking } from "herdr";
import { EMPTY_DIFF, diffView, clip, slash, inside, Gate, within, branchRows } from "./parse.js";
import { location, shown, Pace, Watcher, repoOf, repoStatus } from "./follow.js";
import { filtersOff } from "./guard.js";
import { sh } from "./sh.js";
import * as git from "./git.js";
import * as ui from "./ui.js";

const where = () => JSON.stringify(location());
const caseless = () => window().platform === "windows";
const gitIn = (path, on, off) => git.gitAt(exec, path, on, () => sh(on), off);
/** Git in a folder whose filters aren't known yet (another worktree can have its own). */
const gitInNew = async (path, on) => gitIn(path, on, await filtersOff(exec, path, on, git.READ_MS));
// Past this a load counts as hung: reads time out at 20s, so a healthy one never gets near it.
const LOAD_LIMIT_MS = 60000;

/** The space showing a checkout: its first terminal is in it, and the deepest checkout wins. */
function spaceOf(path, trees, on) {
  const all = panes(), dir = slash(path);
  const placeOf = (s) => { const tabs = new Set((s.tabs ?? []).map((c) => c.id)); return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null; };
  return spaces().find((s) => {
    if ((s.machine ?? null) !== (on ?? null)) return false;
    const at = slash(placeOf(s));
    return Boolean(at) && inside(at, dir, caseless()) && !trees.some((w) => slash(w.path).length > dir.length && inside(at, slash(w.path), caseless()));
  });
}

// Everything read from one folder. A new folder starts from these, so nothing from the last one shows.
const fresh = () => ({
  repo: { git: null, root: null, headSha: null, files: [], limited: false, error: null },
  branch: { branch: null, upstream: null, ahead: 0, behind: 0, remote: null },
  changes: { open: null, closed: false, view: EMPTY_DIFF },
  history: { commits: null, more: false, error: null, unpushed: new Set(), headSha: null, loading: false, sel: null, files: null, open: null, view: EMPTY_DIFF },
  trees: { list: null, branches: null, error: null, loading: false },   // the branch list's data
});

export default class Changes extends View {
  init(_props, cx) {
    Object.assign(this, fresh());
    this.mode = "changes";       // or "history"
    this.menu = false;           // the branch list is open
    this.switching = null;       // the branch being switched to
    this.blocked = null;         // a switch uncommitted changes stopped: offered again with a stash
    this.notice = null;          // the last action's outcome, when it's worth saying
    this.filter = "";
    this.filterInput = InputState.new({ placeholder: "Find or create a branch" });
    this.filterInput.on("change", (_e, cx) => { this.filter = this.filterInput.value(); this.blocked = null; cx.notify(); });
    this.filterInput.on("submit", (_e, cx) => this.submitFilter(cx));
    this.filterInput.on("focus", (_e, cx) => { this.finding = true; cx.notify(); });
    this.filterInput.on("blur", (_e, cx) => { this.finding = false; cx.notify(); });
    this.sync = null;            // { op, context } while a fetch, pull or push runs
    this.committing = false;
    this.note = null;            // the last action's error
    this.gate = new Gate(LOAD_LIMIT_MS);   // the load running, if any
    this.readAt = null;          // when the folder was last read in full
    this.message = "";
    this.messages = new Map();   // messages not committed yet in other repositories, by messageFor
    this.messageFor = null;      // the repository the message in the box is for
    this.pace = new Pace(); this.watcher = new Watcher();
    this.scanned = 0;            // when the git status shown was started
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(500, (cx) => this.tick(cx));
    cx.spawn(async (cx) => { for (;;) { this.command(await nextCommand(), cx); cx.notify(); } });
  }

  /**
   * "changes-fp.<command>" from keys.json or `herdr-app do`: changes, history (or commits), branches (or worktrees:
   * opens or closes the list), switch:<branch>, stash-switch (the offer after a blocked switch), fetch, pull, push, refresh, commit:<n>, file:<n>, worktree:<n>,
   * new-worktree, back, more.
   */
  command(c, cx) {
    const [name, arg] = (c ?? "").split(":"), n = Number(arg), h = this.history;
    if (name === "changes" || name === "history" || name === "commits") this.setMode(name === "changes" ? "changes" : "history", cx);
    else if (name === "branches" || name === "worktrees") this.toggleMenu(cx);
    else if (name === "switch" && arg) this.switchBranch(this.trees.branches?.find((b) => b.name === arg) ?? { name: arg }, cx);
    else if (name === "stash-switch" && this.blocked) this.switchBranch(this.blocked, cx, true);
    else if (name === "fetch" || name === "pull" || name === "push") this.syncWith(name, cx);
    else if (name === "refresh") this.refresh(cx, true);
    else if (name === "worktree" && this.trees.list?.[n]) this.openTree(this.trees.list[n]);
    else if (name === "new-worktree") this.worktreeDialog("new", this.repo.root);
    else if (name === "commit" && h.commits?.[n]) this.openCommit(h.commits[n], cx);
    else if (name === "file" && h.files?.[n]) this.pickCommitFile(h.files[n].path, cx);
    else if (name === "back") this.closeCommit();
    else if (name === "more") this.loadHistory(cx, true);
  }

  // ——— Reading the folder

  /** One visit to a folder: what an earlier visit to the same folder read is stale too. */
  current(context) { return this.context === context && where() === context.key; }

  /** Read the folder again when it's due: after a change in it, or every 10 seconds, while the panel can be seen. */
  tick(cx) {
    const now = Date.now(), due = this.pace.due(now, shown("changes-fp"));
    if (due && !this.committing && !this.gate.blocks(now)) this.refresh(cx, false, !this.pace.stale);
  }

  /**
   * Read the folder again; `force` (the Refresh button) drops a load still running and starts over. `poll`: nothing
   * is known to have changed, so a git status the Files panel or the tab bar just ran will do.
   */
  refresh(cx, force = false, poll = false) {
    const { cwd, on } = location(), key = JSON.stringify({ cwd, on });
    if (key !== this.context?.key) {
      Object.assign(this, fresh());
      this.context = { key }; this.menu = false; this.note = null; this.notice = null; this.blocked = null; this.readAt = null;
      this.pace = new Pace(); this.watcher.stop(); this.scanned = 0;
      this.clearFilter();   // the commit message stays until keepMessage() knows the new folder's repository
      // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
      this.gate.reset(); this.queued = false;
    }
    if (!cwd || this.committing) return;
    const context = this.context, at = Date.now(), run = this.gate.enter(at, force);
    // Asked for meanwhile (a fetch or push just ended): it runs as soon as this one ends.
    if (!run) { this.queued = true; return; }
    const live = () => this.current(context) && this.gate.holds(run);
    if (force) cx.notify();
    this.pace.began();
    cx.spawn(async (cx) => {
      let took = 0;
      try {
        const root = (await repoOf(cwd, on, force))?.root;
        if (!live()) return;
        this.keepMessage(root, on);
        if (!root) { Object.assign(this, fresh()); this.repo.error = "Not a git repository"; return; }
        // Refresh whenever anything in a local repository changes; a remote one waits for the timer.
        if (!on) this.watcher.start(root, cx, (cx) => { this.pace.changed(); this.tick(cx); });
        const scan = await repoStatus(cx, root, on, poll ? Math.max(this.scanned + 1, at - 5000) : at, () => this.context === context);
        if (!scan || !live()) return;
        took = scan.took;
        if (scan.error) throw scan.error;
        const repo = gitIn(root, on, scan.off);
        const readText = (p) => within(readTextFile(p, { on }), git.READ_MS, (ms) => cx.sleep(ms), "Reading a file");
        const [changes, branch] = await Promise.all([git.readChanges(repo, scan.result, readText), git.readBranch(repo)]);
        if (!live()) return;
        this.repo = { git: repo, root, ...changes, error: null };
        this.branch = branch;
        this.readAt = Date.now(); this.scanned = scan.started;
        if (this.mode === "history" && (changes.headSha !== this.history.headSha || this.historyStale())) this.loadHistory(cx, false);
        if (this.menu) this.loadMenu(cx);
        await this.showChanges(context, cx);
      } catch (e) { if (live()) this.repo.error = String(e?.message ?? e); }
      finally {
        if (this.gate.holds(run)) this.pace.ended(Date.now(), took);
        this.gate.leave(run);
        if (this.queued && !this.gate.busy) { this.queued = false; this.refresh(cx); }
        cx.notify();
      }
    });
  }

  /**
   * The commit message is one repository's: moving around in it (a `cd`) keeps the message, moving to another puts it
   * away and brings back that one's. No root: a folder outside any repository.
   */
  keepMessage(root, on) {
    const repo = root ? JSON.stringify([on, root]) : null;
    if (repo === this.messageFor) return;
    if (this.messageFor) {
      if (this.message.trim()) this.messages.set(this.messageFor, this.message);
      else this.messages.delete(this.messageFor);
    }
    this.messageFor = repo;
    this.message = this.messages.get(repo) ?? "";
    this.input.set_value(this.message);
  }

  // ——— Changes

  /** Keep the open file's diff current; the first file opens until another is picked or it's closed. */
  async showChanges(context, cx) {
    const c = this.changes, files = this.repo.files;
    if (c.open && !files.some((f) => f.path === c.open)) { c.open = null; c.view = EMPTY_DIFF; }
    if (!c.open && !c.closed && files.length) c.open = files[0].path;
    if (!c.open) return;
    try { await this.loadDiff(c.open, context, cx); }
    catch { if (this.current(context)) c.view = diffView(["Cannot preview this diff (too large or unreadable)"]); }
  }

  async loadDiff(path, context, cx) {
    const file = this.repo.files.find((f) => f.path === path), repo = this.repo.git;
    if (!file) return;
    const readText = (p) => within(readTextFile(p, { on: repo.on }), git.READ_MS, (ms) => cx.sleep(ms), "Reading the file");
    const { lines, added } = await git.readFileDiff(repo, file, Boolean(this.repo.headSha), readText);
    if (added !== undefined) file.add = added;
    if (this.current(context) && this.changes.open === path) this.changes.view = diffView(clip(lines));
  }

  pick(path, cx) {
    const c = this.changes, context = this.context;
    c.open = c.open === path ? null : path; c.closed = !c.open; c.view = EMPTY_DIFF; this.note = null;
    if (c.open) cx.spawn(async (cx) => {
      try { await this.loadDiff(path, context, cx); }
      catch (e) { if (this.current(context) && c.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e?.message ?? e}`; }
      cx.notify();
    });
    cx.notify();
  }

  commit(cx) {
    const repo = this.repo.git, message = this.message.trim(), context = this.context, box = this.messageFor;
    // Commit all stages with `git add -A`, so a read still running doesn't matter: it needs only a change to commit.
    if (!message || !repo || !this.repo.files.length || this.committing || context?.key !== where()) return;
    this.committing = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        await git.commitAll(repo, message);
        // Only the message that was committed goes: one typed meanwhile, or in another repository, stays.
        if (this.messageFor === box) { if (this.message.trim() === message) { this.message = ""; this.input.set_value(""); } }
        else if (this.messages.get(box)?.trim() === message) this.messages.delete(box);
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e?.message ?? e}`; }
      finally { this.committing = false; this.refresh(cx); cx.notify(); }
    });
    cx.notify();
  }

  // ——— The branch: fetch, pull, push, and its worktrees

  syncWith(op, cx) {
    const repo = this.repo.git, context = this.context, branch = { ...this.branch, hasHead: Boolean(this.repo.headSha) };
    if (!repo || this.sync || this.committing || context?.key !== where()) return;
    this.sync = { op, context }; this.note = null;
    cx.spawn(async (cx) => {
      try { await git.sync(repo, op, branch); }
      catch (e) { if (this.current(context)) this.note = `${op[0].toUpperCase() + op.slice(1)} failed: ${e?.message ?? e}`; }
      finally { this.sync = null; this.refresh(cx); cx.notify(); }
    });
    cx.notify();
  }

  toggleMenu(cx) {
    this.menu = !this.menu && Boolean(this.repo.root);
    this.blocked = null;
    if (this.menu) this.loadMenu(cx);
    else this.clearFilter();
    cx.notify();
  }

  clearFilter() { this.filter = ""; this.filterInput.set_value(""); }

  /** The branch list's data: every branch, and the worktrees that say where each one is checked out. */
  loadMenu(cx) {
    const repo = this.repo.git, t = this.trees, context = this.context;
    if (!repo || t.loading) return;
    t.loading = true;
    cx.spawn(async (cx) => {
      try {
        const [list, branches] = await Promise.all([git.readWorktrees(repo, (path) => gitInNew(path, repo.on)), git.readBranches(repo)]);
        if (this.current(context)) { t.list = list; t.branches = branches; t.error = null; }
      } catch (e) { if (this.current(context)) { t.list = t.list ?? []; t.branches = t.branches ?? []; t.error = String(e?.message ?? e); } }
      finally { t.loading = false; cx.notify(); }
    });
  }

  /** A click on a branch: go to the worktree that has it, or switch this folder to it. */
  pickBranch(row, cx) {
    if (row.kind === "here") { this.menu = false; this.clearFilter(); }
    else if (row.kind === "folder") { this.clearFilter(); this.openTree(row); }
    else this.switchBranch(row, cx);
    cx.notify();
  }

  /** Enter in the filter: the branch named exactly, the only one left, or a new one by that name. */
  submitFilter(cx) {
    const { rows, create } = this.branchMenu(), wanted = this.filter.trim();
    const row = rows.find((r) => r.name === wanted) ?? (rows.length === 1 ? rows[0] : null);
    if (row) this.pickBranch(row, cx);
    else if (create) this.switchBranch({ name: create, create: true }, cx);
  }

  /** Switch this folder to a branch (`create` makes it); with `stash`, uncommitted changes are stashed first. */
  switchBranch(target, cx, stash = false) {
    const repo = this.repo.git, context = this.context, from = this.branch.branch;
    if (!repo || this.switching || this.committing || this.sync || context?.key !== where()) return;
    this.switching = target.name; this.note = null; this.notice = null; this.blocked = null;
    cx.spawn(async (cx) => {
      try {
        const stashed = stash ? await git.stashAndSwitch(repo, target, from) : (await git.switchTo(repo, target), null);
        if (this.current(context)) {
          this.menu = false; this.clearFilter();
          if (stashed) this.notice = `Your changes are stashed as "${stashed}". Back on ${from ?? "that commit"}, git stash pop brings them back.`;
        }
      } catch (e) {
        if (this.current(context)) {
          this.note = `Could not switch to ${target.name}: ${e?.message ?? e}`;
          if (e?.blocked && !stash) this.blocked = target;
        }
      } finally {
        this.switching = null;
        this.refresh(cx, true);
        if (this.menu) this.loadMenu(cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  /** Go to the space showing a checkout, or open one there: unnamed, so the sidebar nests it under its repo. */
  openTree(w) {
    this.menu = false;
    const s = spaceOf(w.path, this.trees.list ?? [], this.repo.git?.on);
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: w.path, machine: this.repo.git?.on ?? "" });
  }

  /**
   * Herdr's worktree dialog: "new" makes one from the repository, "remove" deletes a checkout. With `branch`,
   * Herdr makes the worktree on that branch at once.
   */
  worktreeDialog(action, folder, branch) {
    if (!folder) return;
    const space = action === "remove" ? spaceOf(folder, this.trees.list ?? [], this.repo.git?.on) : spaces().find((s) => s.active);
    const props = { space: space?.id, folder, machine: this.repo.git?.on, ...(branch ? { branch } : { action }) };
    openOverlay({ mod: "worktree", kind: "dialog", width: action === "new" ? 460 : 440, height: action === "new" ? 280 : 260, props });
  }

  /** The branch list as drawn: its rows with their folders shortened, whether a space shows each, and what's offered. */
  branchMenu() {
    const t = this.trees, on = this.repo.git?.on, userHome = on ? null : slash(home());
    const { rows, more, create } = branchRows(t.branches ?? [], t.list ?? [], { root: this.repo.root, caseless: caseless(), filter: this.filter });
    return {
      rows: rows.map((r) => {
        const path = r.path ? slash(r.path) : null;
        const shown = path && userHome && inside(path, userHome, caseless()) ? "~" + path.slice(userHome.length) : path;
        return { ...r, shown, open: r.kind === "folder" && Boolean(spaceOf(r.path, t.list ?? [], on)) };
      }),
      more, create: t.branches ? create : null,
      empty: rows.length || create ? null : t.error || (t.branches ? (this.filter.trim() ? "No branch matches" : "No branches yet") : "Loading branches…"),
    };
  }

  // ——— History

  setMode(mode, cx) {
    if (this.mode === mode) return;
    this.mode = mode; this.note = null;
    if (mode === "history" && (!this.history.commits || this.historyStale())) this.loadHistory(cx, false);
    cx.notify();
  }

  /** History's ↑ marks are the commits ahead of the upstream: a push or fetch since the last read changes them. */
  historyStale() { return Boolean(this.history.commits) && this.history.unpushed.size !== this.branch.ahead; }

  loadHistory(cx, more) {
    const repo = this.repo.git, h = this.history, context = this.context;
    if (!repo || h.loading) return;
    h.loading = true;
    cx.spawn(async (cx) => {
      try {
        const [page, unpushed] = await Promise.all([git.readLog(repo, more ? h.commits?.length ?? 0 : 0), more ? h.unpushed : git.readUnpushed(repo)]);
        if (!this.current(context)) return;
        h.commits = [...(more ? h.commits ?? [] : []), ...page.commits];
        h.more = page.more; h.unpushed = unpushed; h.error = null;
        if (!more) h.headSha = page.commits[0]?.sha ?? null;
        if (h.sel && !h.commits.some((c) => c.sha === h.sel.sha)) this.closeCommit();
      } catch (e) { if (this.current(context)) { h.commits = h.commits ?? []; h.more = false; h.error = String(e?.message ?? e); } }
      finally { h.loading = false; cx.notify(); }
    });
  }

  openCommit(c, cx) {
    const h = this.history, repo = this.repo.git, context = this.context;
    Object.assign(h, { sel: c, files: null, open: null, view: EMPTY_DIFF }); this.note = null;
    cx.spawn(async (cx) => {
      try {
        const files = await git.readCommitFiles(repo, c.sha);
        if (!this.current(context) || h.sel !== c) return;
        h.files = files;
        if (files.length) await this.pickCommitFile(files[0].path, cx);
      } catch (e) { if (this.current(context)) { h.files = []; this.note = `Cannot read this commit: ${e?.message ?? e}`; } }
      finally { cx.notify(); }
    });
    cx.notify();
  }

  async pickCommitFile(path, cx) {
    const h = this.history, c = h.sel, context = this.context;
    if (!c) return;
    h.open = path; h.view = EMPTY_DIFF; cx.notify();
    const lines = await git.readCommitDiff(this.repo.git, c.sha, path);
    if (this.current(context) && h.sel === c && h.open === path) h.view = diffView(clip(lines));
    cx.notify();
  }

  closeCommit() { Object.assign(this.history, { sel: null, files: null, open: null, view: EMPTY_DIFF }); }

  // ——— Drawing

  render(cx) {
    if (!checking() && where() !== this.context?.key) this.refresh(cx);
    const t = theme(), font = { size: settings().font_size, mono: settings().font_family ?? "JetBrains Mono" };
    const history = this.mode === "history";
    const body = history ? this.historyBody(t, font) : this.changesBody(t);
    return v_flex().id("changes").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.typing || this.finding) { this.typing = false; this.finding = false; this.handle.focus(); }
        else if (this.menu) { this.menu = false; this.clearFilter(); this.blocked = null; }
        else return;
        cx.stop_propagation(); cx.notify();
      })
      .when(Boolean(this.repo.root), (e) => e.child(ui.branchBar({ ...this.branch, headSha: this.repo.headSha },
        { menu: this.menu, syncing: this.sync?.context === this.context ? this.sync.op : this.sync ? "other" : null, loading: this.gate.busy, readAt: this.readAt }, t,
        { toggle: (cx) => this.toggleMenu(cx), sync: (op, cx) => this.syncWith(op, cx), refresh: (cx) => this.refresh(cx, true) })))
      // A failed read keeps what was read before on screen: say so, or it passes for the current state.
      .when(Boolean(this.repo.root && this.repo.error), (e) => e.child(ui.banner(this.repo.error, this.readAt, t)))
      .when(this.menu, (e) => e.child(ui.branchMenu(this.branchMenu(), {
        input: this.filterInput, finding: this.finding, switching: this.switching, blocked: this.blocked,
        current: this.branch.branch ?? (this.repo.headSha ? this.repo.headSha.slice(0, 7) : "this commit"),
      }, t, {
        pick: (r, cx) => this.pickBranch(r, cx),
        create: (name, cx) => this.switchBranch({ name, create: true }, cx),
        stash: (cx) => { if (this.blocked) this.switchBranch(this.blocked, cx, true); },
        cancel: (cx) => { this.blocked = null; this.note = null; cx.notify(); },
        newTree: (r) => this.worktreeDialog("new", this.repo.root, r.name),
        remove: (r) => this.worktreeDialog("remove", r.path),
        newWorktree: (cx) => { this.menu = false; this.worktreeDialog("new", this.repo.root); cx.notify(); },
      })))
      .child(ui.tabBar(this.mode, body.files, t, (mode, cx) => this.setMode(mode, cx)))
      // History's commit list has no diff under it until a commit is opened: the list takes the room.
      .child(ui.listBox(history ? "changes-clist" : "changes-list", body.rows, body.rows.length, body.empty, t, history && !this.history.sel))
      .when(!history && this.repo.limited, (e) => e.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .when(!history || Boolean(this.history.sel), (e) => e.child(ui.diffPane(history ? "changes-cdiff" : "changes-diff", body.view, body.hint, font, t)))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .when(Boolean(this.notice), (e) => e.child(div().id("notice").px(10).pb(8).text_size(11).text_color(t.muted).cursor_pointer().tooltip("Click to dismiss")
        .on_click((_e, cx) => { this.notice = null; cx.notify(); }).child(this.notice)))
      .when(!history && Boolean(this.repo.root), (e) => e.child(ui.commitBox(this.input, {
        typing: this.typing, count: this.repo.files.length, busy: this.committing,
        ready: Boolean(this.message.trim() && this.repo.files.length && !this.committing),
      }, t, (cx) => this.commit(cx))));
  }

  changesBody(t) {
    const { files, error, root } = this.repo, open = this.changes.open;
    return {
      files,
      rows: files.map((f) => ui.fileRow(f, open === f.path, (cx) => this.pick(f.path, cx), t, `change-${f.path}`)),
      empty: files.length ? null
        : !root ? error || (this.gate.busy ? "Loading changes…" : "No folder")
        : error ? "Could not read the changes" : this.readAt ? "No uncommitted changes" : "Loading changes…",
      view: this.changes.view,      hint: !open && files.length ? "Select a file to view its changes" : null,
    };
  }

  historyBody(t, { mono }) {
    const h = this.history, on = {
      open: (c, cx) => this.openCommit(c, cx), more: (cx) => this.loadHistory(cx, true),
      back: (cx) => { this.closeCommit(); cx.notify(); }, file: (path, cx) => this.pickCommitFile(path, cx),
    };
    if (h.sel) return {
      files: h.files ?? [],
      rows: ui.commitDetail(h.sel, h.files ?? [], h.open, mono, t, on),
      empty: h.files ? (h.files.length ? null : "No file changes") : "Loading commit…",
      view: h.view, hint: null,
    };
    return {
      files: [],
      rows: ui.commitRows(h.commits ?? [], { unpushed: h.unpushed, more: h.more, loading: h.loading, mono }, t, on),
      empty: h.commits?.length ? null : h.error || (this.repo.root ? "Loading commits…" : this.repo.error || "No folder"),
      view: EMPTY_DIFF,
      hint: null,
    };
  }
}
