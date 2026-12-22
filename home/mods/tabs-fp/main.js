import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
// file-preview's clone of Herdr's tabs (0.1.12, with what 0.1.21 fixed): the same bar plus a Preview button that
// opens file-preview in the side panel, the stack child "file-preview" of the main-fp layout.
import { spaces, panes, run, openOverlay, theme, window, shared, layout, settings, keys } from "herdr";
import { location, inFront, Pace, repoOf, repoStatus } from "./follow.js";

const PREVIEW = "file-preview";
const PANEL_W = 368;   // the side panel's width in main-fp.json: where a tab never resized starts

// A keys.json combo as Herdr's status bar writes it: "cmd-shift-e" is ⌘⇧E on macOS, Ctrl+Shift+E elsewhere.
function shortcut(combo, mac) {
  const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
  const parts = combo.endsWith("--") ? [...combo.slice(0, -2).split("-"), "-"] : combo.split("-");
  return parts.map(p => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
}

/** The Preview button's hover: what it does, and the key bound to the same (the launcher's). */
function previewTip(mac) {
  const k = keys().find(b => b.section === "global" && b.action === `mod.open:${PREVIEW}-panel`);
  return "Open or close the file preview" + (k ? ` (${shortcut(k.keys, mac)})` : "");
}

const COUNT_MS = 4000;   // fp: how often the Git button's count is read again

/** A saved object, or an empty one when what's stored isn't one: a bad value must not take the tab bar down. */
function saved(name) {
  try {
    const value = JSON.parse(localStorage.getItem(name) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  return {};
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.panels = saved("panels");
    this.widths = saved("widths");
    this.dirty = null; this.dirtyKey = null;   // fp: uncommitted files in the focused folder's repo (null: not a repo)
    this.pace = new Pace(COUNT_MS);
    cx.timer.every(1000, cx => { if (this.pace.due(Date.now(), inFront())) this.countChanges(cx); });
  }

  /** fp: count uncommitted files (staged, unstaged, untracked) for the Git button; at most one count at a time. */
  countChanges(cx) {
    const where = location(), k = JSON.stringify(where);
    // A count older than a minute is taken as hung (git has 20s), so it can't stop the badge for good.
    const busy = this.counting && Date.now() - this.counting.at < 60000;
    if (busy || !where.cwd) { if (!where.cwd && this.dirty !== null) { this.dirty = null; cx.notify(); } return; }
    const run = this.counting = { at: Date.now() };
    this.pace.began();
    cx.spawn(async cx => {
      let n = null, took = 0;
      try {
        const repo = await repoOf(where.cwd, where.on);
        // A panel that is open has just read the same: its status will do.
        const scan = repo && await repoStatus(cx, repo.root, where.on, run.at - COUNT_MS, () => this.counting === run);
        if (scan?.result?.code === 0) n = scan.result.stdout.split("\0").filter(Boolean).length;
        took = scan?.took ?? 0;
      } catch {}
      if (this.counting !== run) return;   // given up on: a newer count runs
      this.counting = null; this.pace.ended(Date.now(), took);
      if (k !== JSON.stringify(location())) return this.countChanges(cx);   // the focus moved meanwhile
      if (n !== this.dirty || k !== this.dirtyKey) { this.dirty = n; this.dirtyKey = k; cx.notify(); }
    });
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel's width is remembered per tab (the layout keeps one for the whole window):
  // switching tab or space resizes it to that tab's, and a drag records it for the tab shown.
  syncWidth(tab, panel) {
    const px = panel?.size?.px;
    if (!tab || typeof px !== "number") return;
    if (tab.id !== this.widthTab) {
      const first = this.widthTab === undefined;
      this.widthTab = tab.id;
      // On start a tab never resized keeps the width shown, as its own.
      if (first && this.widths[tab.id] === undefined) { this.keepWidth(tab.id, px); return; }
      const want = this.widths[tab.id] ?? PANEL_W;
      if (Math.abs(want - px) >= 1) {
        this.widthPending = { want, until: Date.now() + 1000 };
        run("layout.resize", { id: "panel", px: want });
      }
      return;
    }
    // Until the resize lands, the old width isn't this tab's.
    if (this.widthPending) {
      if (Math.abs(px - this.widthPending.want) >= 1 && Date.now() < this.widthPending.until) return;
      this.widthPending = null;
    }
    this.keepWidth(tab.id, px);
  }

  keepWidth(id, px) {
    if (this.widths[id] === px || (this.widths[id] === undefined && px === PANEL_W)) return;
    this.widths[id] = px;
    // Closed tabs go with the next write.
    const open = new Set(spaces().flatMap(s => s.tabs.map(x => x.id)));
    for (const k of Object.keys(this.widths)) if (!open.has(k)) delete this.widths[k];
    localStorage.setItem("widths", JSON.stringify(this.widths));
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) || (stored === PREVIEW && find(layout(), PREVIEW)) ? stored : null;   // fp: Preview may be gone from the layout
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render(cx) {
    const t = theme();
    if (this.dirtyKey !== JSON.stringify(location()) && !this.counting) this.countChanges(cx);   // fp: the focus moved
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active), selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected; this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = c.named ? c.name : program?.name ?? "Terminal";   // an unnamed tab's name is only its number
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const enabled = shared("workspace.panels") ?? ["files", "changes"];
    // fp: dividers keep + with the tabs it opens, apart from the panel buttons and the window's.
    const divider = () => div().w(1).h(16).mx(4).flex_none().bg(t.border);
    const panels = enabled.includes("files") || enabled.includes("changes") || Boolean(find(root, PREVIEW));
    this.syncPanel(space, panel, body, enabled);
    this.syncWidth(shown.find(c => c.active), panel);
    const panelButton = (id, label, icon, tip, badge) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted).when(Boolean(tip), el => el.tooltip(tip))
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else {
            run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" });
            if (id === PREVIEW) run(`${PREVIEW}.focus-side`);   // file-preview takes the keyboard
          }
        }).child(svg(icon).size(14)).child(label)
        .when(Boolean(badge), el => el.child(div().h(16).min_w(16).px(4).flex().items_center().justify_center().rounded(8).bg(t.blocked).text_color(t.background).text_size(10).font_semibold().child(badge)));
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => this.wheel(e))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .when(panels, el => el.child(divider()))
      .when(enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
      .when(enabled.includes("changes"), el => el.child(panelButton("changes", "Git", "mods/changes/changes.svg", this.dirty ? `${this.dirty} uncommitted ${this.dirty === 1 ? "change" : "changes"}` : null, this.dirty ? (this.dirty > 99 ? "99+" : String(this.dirty)) : null)))
      .when(Boolean(find(root, PREVIEW)), el => el.child(panelButton(PREVIEW, "Preview", "mods/file-preview/icons/file-md.svg", previewTip(w?.platform === "macos"))))
      .when(w?.buttons, el => el.child(divider()).child(button("minimize", w.platform === "windows" ? svg("mods/tabs-fp/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-fp/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-fp/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
