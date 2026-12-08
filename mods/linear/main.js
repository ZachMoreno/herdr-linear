// Linear: my issues beside the focused worktree, the way Checks shows its PRs.
// This worktree's issue on top, then In Progress / Todo / Backlog, done folded at
// the bottom. Click an issue for its detail: state, description, comments, and
// "Start" — a new worktree on the issue's branch, opened as a space with an agent.
// Requests go through bin/linear.py, which reads LINEAR_API_KEY; the mod never sees it.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, TextView, Textarea, TextareaState } from "gpui-base";
import { spaces, panes, focused, exec, theme, window, settings, appHome, home, run, knownAgents, readTextFile, shared, props, nextCommand } from "herdr";

const POLL_MS = 60000, DETAIL_POLL_MS = 30000;
const icon = (name) => `mods/linear/${name}.svg`;
const boldFamily = () => {
  const family = settings().font_family ?? "JetBrains Mono";
  return family === "JetBrains Mono" ? "JetBrainsMono Nerd Font" : family;
};

const ISSUE = `id identifier title url priority priorityLabel updatedAt branchName
  state { id name type color } assignee { id name } labels { nodes { name color } }`;
const LIST_QUERY = `query {
  viewer {
    id name
    active: assignedIssues(first: 100, orderBy: updatedAt,
      filter: { state: { type: { in: ["triage", "backlog", "unstarted", "started"] } } }) { nodes { ${ISSUE} } }
    done: assignedIssues(first: 25, orderBy: updatedAt,
      filter: { state: { type: { in: ["completed", "canceled"] } }, updatedAt: { gt: "-P14D" } }) { nodes { ${ISSUE} completedAt canceledAt } }
  }
}`;
const ONE_QUERY = `query($id: String!) { issue(id: $id) { ${ISSUE} } }`;
const DETAIL_QUERY = `query($id: String!) { issue(id: $id) {
  ${ISSUE} description createdAt creator { name } project { name } cycle { number }
  team { id key states { nodes { id name type color position } } }
  parent { identifier title state { type color name } }
  children { nodes { identifier title state { type color name } } }
  attachments { nodes { title url } }
  comments(first: 100) { nodes { id body createdAt user { name } botActor { name } parent { id } } }
} }`;
const UPDATE = `mutation($id: String!, $stateId: String!) { issueUpdate(id: $id, input: { stateId: $stateId }) { success } }`;
const COMMENT = `mutation($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success } }`;

// List groups: one per workflow state, furthest along first.
const TYPE_ORDER = ["started", "unstarted", "triage", "backlog"];

async function linear(query, variables) {
  const r = await exec(`${appHome()}/mods/linear/bin/linear.py`, [JSON.stringify({ query, variables })], { timeout: 40000 });
  let out;
  try { out = JSON.parse(r.stdout); } catch { throw new Error(r.stderr?.trim() || "Linear helper failed"); }
  if (out.error) throw new Error(out.error);
  return out.data;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

function span(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}
const ago = (iso) => iso ? `${span(Date.now() - Date.parse(iso))} ago` : "";
const ids = (text) => [...(text ?? "").matchAll(/\b([a-z][a-z0-9]{1,9})-(\d{1,6})\b/gi)].map((m) => `${m[1]}-${m[2]}`.toUpperCase());
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "issue";
const hex = (c, fallback) => (typeof c === "string" && /^#[0-9a-f]{3,8}$/i.test(c) ? c : fallback);
const PRIORITY = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" };

export default class Linear extends View {
  init(_props, cx) {
    this.active = []; this.done = []; this.branchIssues = []; this.showDone = false;
    this.scroll = ScrollHandle.new(); this.detailScroll = ScrollHandle.new();
    this.scopes = JSON.parse(localStorage.getItem("scopes") ?? "{}"); this.scope = "all";
    this.moveToStarted = localStorage.getItem("move-to-started") !== "false";
    this.issue = null; this.detail = null; this.menu = null; this.busy = null; this.note = null; this.last = 0;
    this.composer = TextareaState.new({ placeholder: "Leave a comment…", rows: 3 });
    this.composer.on("change", (_e, cx) => cx.notify());
    this.refresh(cx);
    this.listen(cx);
    // Render may not notify: a moved focus and an agent's ask are looked for here instead.
    cx.timer.every(250, (cx) => {
      if (JSON.stringify(location()) !== this.context) this.refresh(cx);
      this.takeFocus(cx);
    });
    cx.timer.every(4000, (cx) => {
      if (Date.now() - this.last >= POLL_MS) this.refresh(cx);
      if (this.issue && !this.detailLoading && Date.now() - (this.detailAt ?? 0) >= DETAIL_POLL_MS) this.loadDetail(this.issue, cx);
    });
  }

  // keys.json may bind "linear:refresh" and "linear:back".
  listen(cx) {
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") { if (this.issue) this.loadDetail(this.issue, cx); else { this.last = 0; this.refresh(cx); } }
        else if (c === "back") this.back(cx);
        cx.notify();
      }
    });
  }

  // ---- reading ----

  refresh(cx) {
    const { cwd, on } = location(), context = JSON.stringify({ cwd, on });
    if (context !== this.context) {
      this.context = context; this.root = null; this.branch = null; this.branchIssues = []; this.worktrees = [];
      this.seeded = false;
    }
    if (this.loading) { this.again = true; return; }
    this.loading = true; this.last = Date.now();
    cx.spawn(async (cx) => {
      try {
        const [git, data] = await Promise.all([cwd ? this.readGit(cwd, on) : null, linear(LIST_QUERY)]);
        if (this.context !== context) return;
        this.me = data.viewer;
        this.active = data.viewer.active.nodes;
        this.done = data.viewer.done.nodes;
        this.error = null;
        if (git) Object.assign(this, git);
        else { this.root = null; this.branch = null; }
        // This worktree's issues: named in the branch, Linear's branchName for it, or bound by Branch Issue.
        const wanted = new Set([...ids(this.branch), ...(git?.bound ?? [])]);
        const known = [...this.active, ...this.done];
        for (const i of known) if (this.branch && i.branchName === this.branch) wanted.add(i.identifier);
        const found = await Promise.all([...wanted].map(async (id) =>
          known.find((i) => i.identifier === id) ?? (await linear(ONE_QUERY, { id }).catch(() => null))?.issue));
        if (this.context !== context) return;
        this.branchIssues = found.filter(Boolean);
        if (!this.seeded && this.root) {
          this.seeded = true;
          this.scope = this.scopes[this.root] ?? (git.linked && this.branchIssues.length ? "worktree" : "all");
        }
      } catch (e) {
        if (this.context === context) this.error = String(e.message ?? e);
      } finally {
        this.loading = false; cx.notify();
        if (this.again) { this.again = false; this.refresh(cx); }
      }
    });
    cx.notify();
  }

  async readGit(cwd, on) {
    const g = (args, opt = {}) => exec("git", args, { cwd, on, ...opt });
    const top = await g(["rev-parse", "--show-toplevel"]);
    if (top.code !== 0) return null;
    const root = top.stdout.trim();
    const [branch, dirs, list] = await Promise.all([
      g(["branch", "--show-current"]),
      g(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"]),
      g(["worktree", "list", "--porcelain"]),
    ]);
    const name = branch.stdout.trim() || null;
    const [gitDir, common] = dirs.stdout.trim().split("\n");
    const bound = name ? (await g(["config", "--get", `branch.${name}.herdr-issue`])).stdout.trim() : "";
    const worktrees = list.stdout.split("\n\n").map((b) => ({
      path: /^worktree (.+)$/m.exec(b)?.[1], branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1],
    })).filter((w) => w.path && w.branch);
    // The main checkout's folder names the repo: ~/.herdr/worktrees/<repo>/<branch>.
    const repoDir = common?.replace(/\/\.git\/?$/, "") ?? root;
    return { root, on, branch: name, bound: ids(bound), worktrees, linked: gitDir !== common, repo: repoDir.split("/").pop() };
  }

  open(identifier, cx) {
    this.issue = identifier; this.detail = null; this.menu = null; this.note = null; this.composer.set_value("");
    this.loadDetail(identifier, cx);
    cx.notify();
  }

  loadDetail(identifier, cx) {
    this.detailLoading = true; this.detailAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        const data = await linear(DETAIL_QUERY, { id: identifier });
        if (this.issue !== identifier) return;
        if (!data.issue) throw new Error(`${identifier} not found`);
        this.detail = data.issue; this.detailError = null;
      } catch (e) {
        if (this.issue === identifier) this.detailError = String(e.message ?? e);
      } finally {
        this.detailLoading = false; cx.notify();
      }
    });
  }

  back(cx) {
    this.issue = null; this.detail = null; this.detailError = null; this.menu = null; this.note = null;
    cx.notify();
  }

  // ---- changing ----

  mutate(label, query, variables, cx) {
    if (this.busy) return;
    const identifier = this.issue;
    this.busy = label; this.menu = null; this.note = null;
    cx.spawn(async (cx) => {
      try {
        await linear(query, variables);
        if (label === "comment") this.composer.set_value("");
      } catch (e) {
        this.note = `${label === "comment" ? "Comment" : "Update"} failed: ${e.message ?? e}`;
      } finally {
        this.busy = null;
        if (this.issue === identifier) this.loadDetail(identifier, cx);
        this.last = 0; this.refresh(cx); cx.notify();
      }
    });
    cx.notify();
  }

  // The checkout already on this issue's branch, if there is one.
  worktreeFor(issue) {
    return (this.worktrees ?? []).find((w) => w.branch === issue.branchName) ?? null;
  }

  openWorktree(w) {
    const machine = this.on ?? null;
    const space = spaces().find((s) => s.folder === w.path && (s.machine ?? null) === machine);
    if (space) run("space.select", { id: space.id });
    else run("space.new", { folder: w.path, machine: machine ?? "", tab: w.branch });
  }

  // A new worktree on the issue's branch, from the remote's default branch, as a new space.
  start(issue, agentKey, cx) {
    if (this.busy || !this.root) return;
    const { root, on, repo } = this, identifier = this.issue;
    this.busy = "start"; this.menu = null; this.note = null;
    cx.spawn(async (cx) => {
      const g = async (args, timeout) => {
        const r = await exec("git", args, { cwd: root, on, timeout: timeout ?? 60000 });
        if (r.code !== 0) throw new Error(r.stderr?.trim() || r.stdout?.trim() || `git ${args[0]} failed`);
        return r.stdout.trim();
      };
      try {
        const branch = issue.branchName || slug(`${issue.identifier}-${issue.title}`).slice(0, 60);
        const userHome = on ? (await exec("sh", ["-c", 'printf %s "$HOME"'], { on })).stdout.trim() : home();
        const conf = JSON.parse((await readTextFile(`${appHome()}/settings.json`)) ?? "{}");
        const dir = (conf?.worktrees?.directory ?? "~/.herdr/worktrees").replace(/^~(?=\/|$)/, userHome).replace(/\/+$/, "");
        const path = `${dir}/${repo}/${slug(branch)}`;
        const exists = (await exec("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: root, on })).code === 0;
        if (exists) {
          await g(["worktree", "add", "--", path, branch], 600000);
        } else {
          const head = await exec("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { cwd: root, on });
          const base = head.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "main";
          const fetched = await exec("git", ["fetch", "--no-tags", "origin", base], { cwd: root, on, timeout: 120000 });
          await g(["worktree", "add", "-b", branch, "--", path, fetched.code === 0 ? "FETCH_HEAD" : base], 600000);
        }
        // Branch Issue reads the same binding, so both panels know the checkout's issue.
        await g(["config", `branch.${branch}.herdr-issue`, issue.identifier]);
        const agent = agentKey === "terminal" ? null
          : (await knownAgents({ on }).catch(() => [])).find((a) => a.key === agentKey && a.installed);
        const task = `Work on Linear issue ${issue.identifier}: ${issue.title}\n${issue.url}\n\nRead the issue and its comments first.`;
        run("space.new", { folder: path, machine: on ?? "", tab: issue.identifier, ...(agent ? { argv: agent.run, task } : {}) });
        if (agentKey !== "terminal" && !agent) this.note = `${agentKey} isn't installed; opened a terminal instead.`;
        if (this.moveToStarted && !["started", "completed", "canceled"].includes(issue.state.type)) {
          const started = [...(this.detail?.team?.states?.nodes ?? [])].filter((s) => s.type === "started").sort((a, b) => a.position - b.position)[0];
          if (started) await linear(UPDATE, { id: issue.id, stateId: started.id });
        }
      } catch (e) {
        this.note = `Start failed: ${e.message ?? e}`;
      } finally {
        this.busy = null;
        if (this.issue === identifier) this.loadDetail(identifier, cx);
        this.last = 0; this.refresh(cx); cx.notify();
      }
    });
    cx.notify();
  }

  browse(url) {
    if (!url) return;
    const platform = window()?.platform;
    exec(platform === "macos" ? "open" : platform === "windows" ? "explorer" : "xdg-open", [url]).catch(() => {});
  }

  copy(text, cx) {
    if (cx?.write_to_clipboard) cx.write_to_clipboard(text);
    else exec("sh", ["-c", 'printf %s "$1" | (wl-copy 2>/dev/null || xclip -selection clipboard)', "sh", text]).catch(() => {});
    this.copied = text; this.copiedAt = Date.now();
  }

  // ---- drawing: shared ----

  stateDot(state, t, size = 13) {
    const color = hex(state?.color, t.dim), type = state?.type;
    const ring = div().size(size).flex_none().rounded_full().flex().items_center().justify_center();
    if (type === "completed" || type === "canceled") return ring.bg(color);
    if (type === "started") return ring.border_2().border_color(color).child(div().size(Math.round(size / 2.6)).rounded_full().bg(color));
    if (type === "unstarted") return ring.border_2().border_color(color);
    return ring.border_1().border_color(color);
  }

  priority(p, t) {
    if (!PRIORITY[p]) return null;
    return div().flex_none().text_size(11).text_color(p === 1 ? t.ansi1 : p === 2 ? t.ansi3 : t.dim).child(PRIORITY[p]);
  }

  iconButton(id, name, t, onClick, size = 14) {
    return div().id(id).size(26).flex().flex_none().items_center().justify_center().rounded(6).text_color(t.dim)
      .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx))
      .child(svg(icon(name)).size(size));
  }

  button(id, label, t, { primary, enabled = true, onClick }) {
    return div().id(id).h(26).px(10).flex().flex_none().items_center().rounded(6).text_size(12)
      .bg(primary && enabled ? t.solid : t.raised).text_color(!enabled ? t.dim : primary ? t.solid_foreground : t.foreground)
      .border_1().border_color(t.border)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(primary ? t.accent : t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(label);
  }

  menuItem(id, label, t, onClick, { enabled = true, checked } = {}) {
    return h_flex().id(id).h(26).px(8).gap(8).items_center().rounded(5).text_size(12)
      .text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .when(checked !== undefined, (e) => e.child(div().w(12).flex_none().text_color(t.accent).child(checked ? "✓" : "")))
      .child(label);
  }

  // ---- drawing: the list ----

  // Each issue once: the agent's pinned list first, then this worktree's, then the rest.
  shown() {
    const isDone = (i) => ["completed", "canceled"].includes(i.state.type);
    const seen = new Set(this.mentioned?.ids ?? []);
    const once = (list) => list.filter((i) => !seen.has(i.identifier) && seen.add(i.identifier));
    const top = once(this.branchIssues.filter((i) => !isDone(i)));
    if (this.scope === "worktree") return { top, rest: [], done: once(this.branchIssues.filter(isDone)) };
    const rest = once(this.active);
    return { top, rest, done: once([...this.branchIssues.filter(isDone), ...this.done]) };
  }

  groups(items) {
    const by = new Map();
    for (const i of items) {
      if (!by.has(i.state.name)) by.set(i.state.name, { state: i.state, items: [] });
      by.get(i.state.name).items.push(i);
    }
    // Within a type, a later state (In Review after In Progress) comes first, as Linear's board reads right to left.
    const rank = (g) => TYPE_ORDER.indexOf(g.state.type);
    return [...by.values()].sort((a, b) => rank(a) - rank(b) || b.state.name.localeCompare(a.state.name));
  }

  setScope(scope) {
    this.scope = scope;
    if (this.root) { this.scopes[this.root] = scope; localStorage.setItem("scopes", JSON.stringify(this.scopes)); }
  }

  scopeSwitch(t) {
    const seg = (id, label) => div().id(`scope-${id}`).h(22).px(8).flex().items_center().rounded(5).text_size(11)
      .bg(this.scope === id ? t.selected : t.background).text_color(this.scope === id ? t.foreground : t.dim)
      .cursor_pointer().hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.setScope(id); cx.notify(); }).child(label);
    return h_flex().flex_none().p(2).gap(2).rounded(7).border_1().border_color(t.border)
      .child(seg("all", "Mine")).child(seg("worktree", "Worktree"));
  }

  card(issue, t, here) {
    const labels = issue.labels?.nodes ?? [];
    return h_flex().id(`issue-${issue.identifier}`).flex_none().px(10).py(8).gap(8).items_start().rounded(8).border_1()
      .border_color(here ? t.accent : t.border).bg(here ? t.raised : t.background)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.open(issue.identifier, cx))
      .child(v_flex().pt(2).child(this.stateDot(issue.state, t)))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(h_flex().gap(6).items_start().min_w(0)
          .child(div().flex_none().font_family(boldFamily()).font_bold().text_color(t.foreground).child(issue.identifier))
          .child(div().flex_1().min_w(0).child(issue.title)))
        .child(h_flex().gap(8).min_w(0).text_size(11).text_color(t.dim)
          .child(div().flex_none().child(here ? "this worktree" : issue.state.name))
          .when(Boolean(PRIORITY[issue.priority]), (e) => e.child(this.priority(issue.priority, t)))
          .children(labels.slice(0, 3).map((l) => h_flex().flex_none().gap(4).items_center()
            .child(div().size(7).rounded_full().bg(hex(l.color, t.dim))).child(l.name)))
          .child(div().flex_1())
          .when(here && issue.assignee && issue.assignee.id !== this.me?.id, (e) => e.child(div().flex_none().child(issue.assignee.name)))))
      .child(svg(icon("chevron-right")).size(14).flex_none().text_color(t.dim));
  }

  doneRow(issue, t) {
    return h_flex().id(`done-${issue.identifier}`).h(28).flex_none().px(10).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.open(issue.identifier, cx))
      .child(this.stateDot(issue.state, t, 11))
      .child(div().flex_none().text_color(t.dim).child(issue.identifier))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(issue.title))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(issue.completedAt || issue.canceledAt || issue.updatedAt)));
  }

  renderList(t) {
    const { top, rest, done } = this.shown();
    const pinned = this.mentioned ? Object.values(this.mentioned.items).filter((i) => i && !i.missing && !["completed", "canceled"].includes(i.state.type)) : [];
    const count = top.length + rest.length + pinned.length;
    const none = this.scope === "worktree" ? `No issue for ${this.branch ?? "this worktree"}` : "Nothing assigned to you";
    const empty = this.error || (this.loading && !this.me ? "Loading issues…" : none);
    const list = v_flex().id("linear-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(8).gap(6)
      .when(Boolean(this.mentioned), (e) => e.child(this.mentionedGroup(t)))
      .children(top.map((i) => this.card(i, t, true)));
    for (const g of this.groups(rest)) {
      list.child(h_flex().mt(4).px(4).h(20).flex_none().gap(6).items_center().text_size(11).text_color(t.muted)
        .child(this.stateDot(g.state, t, 10)).child(g.state.name).child(div().text_color(t.dim).child(String(g.items.length))));
      list.children(g.items.map((i) => this.card(i, t, false)));
    }
    list.when(!count, (e) => e.child(div().p(8).text_color(this.error ? t.ansi1 : t.dim).child(empty)))
      .when(done.length > 0, (e) => e
        .child(h_flex().id("done-toggle").mt(6).h(28).flex_none().px(6).gap(6).items_center().rounded(6).cursor_pointer()
          .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.showDone = !this.showDone; cx.notify(); })
          .child(svg(icon(this.showDone ? "chevron-down" : "chevron-right")).size(13))
          .child(`Done recently · ${done.length}`))
        .when(this.showDone, (e) => e.children(done.map((i) => this.doneRow(i, t)))));
    const started = [...pinned, ...top, ...rest].filter((i) => i.state.type === "started").length;
    return [
      h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_size(12).text_color(t.muted).child(`${count} active`))
        .when(started > 0, (e) => e.child(div().text_size(11).text_color(t.working).child(`${started} in progress`)))
        .child(div().flex_1())
        .child(this.scopeSwitch(t))
        .child(this.refreshButton(t, (cx) => { this.last = 0; this.refresh(cx); }, this.loading)),
      div().flex_1().min_h(0).relative().child(list).child(Scrollbar.vertical("linear-list").absolute().inset_0()),
    ];
  }

  refreshButton(t, onClick, spinning) {
    return div().id("linear-refresh").size(24).flex().flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => onClick(cx))
      .child(spinning ? svg(icon("refresh")).size(13).spin(900) : svg(icon("refresh")).size(13));
  }

  // ---- drawing: one issue ----

  pill(id, t, children, onClick, open) {
    return h_flex().id(id).h(24).px(8).gap(6).flex_none().items_center().rounded(6).border_1().border_color(t.border)
      .text_size(12).bg(open ? t.selected : t.background)
      .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .children(children);
  }

  startRow(d, t) {
    const row = h_flex().gap(6).items_center().flex_wrap();
    if (this.busy === "start") return row.child(svg(icon("spinner")).size(13).text_color(t.working).spin(900))
      .child(div().text_size(12).text_color(t.muted).child("Creating worktree…"));
    const w = this.worktreeFor(d);
    if (w) {
      const here = w.branch === this.branch;
      return row.child(this.button("open-worktree", here ? "This worktree" : "Open worktree", t, { primary: !here, enabled: !here, onClick: () => this.openWorktree(w) }))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(w.path.replace(home(), "~")));
    }
    if (!this.root) return row.child(div().text_size(12).text_color(t.dim).child("Focus a pane in this repo to start a worktree"));
    const open = this.menu === "start";
    const caret = div().id("start-menu").h(26).w(26).min_w(26).flex().flex_none().items_center().justify_center()
      .rounded_r(6).border_1().border_color(t.border).bg(open ? t.selected : t.solid)
      .text_color(open ? t.foreground : t.solid_foreground).cursor_pointer().hover((s) => s.bg(t.accent))
      .on_click((_e, cx) => { this.menu = open ? null : "start"; cx.notify(); })
      .child(svg(icon("chevron-down")).size(13));
    const main = this.button("start", "Start with Claude", t, { primary: true, onClick: (cx) => this.start(d, "claude", cx) });
    return v_flex().gap(6)
      .child(row.child(h_flex().flex_none().items_center().child(main.rounded_r(0).border_r(0)).child(caret))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(d.branchName)))
      .when(open, (e) => e.child(v_flex().p(4).rounded(7).border_1().border_color(t.border).bg(t.popover)
        .child(this.menuItem("start-claude", "Start with Claude", t, (cx) => this.start(d, "claude", cx)))
        .child(this.menuItem("start-codex", "Start with Codex", t, (cx) => this.start(d, "codex", cx)))
        .child(this.menuItem("start-terminal", "Start with a terminal", t, (cx) => this.start(d, "terminal", cx)))
        .child(div().h(1).mx(4).my(4).bg(t.border))
        .child(this.menuItem("start-move", "Move to In Progress", t, (cx) => {
          this.moveToStarted = !this.moveToStarted; localStorage.setItem("move-to-started", String(this.moveToStarted)); cx.notify();
        }, { checked: this.moveToStarted }))
        .child(this.menuItem("copy-branch", "Copy branch name", t, (cx) => { this.menu = null; this.copy(d.branchName, cx); cx.notify(); }))));
  }

  stateMenu(d, t) {
    const states = [...(d.team?.states?.nodes ?? [])].sort((a, b) => a.position - b.position);
    const order = ["triage", "backlog", "unstarted", "started", "completed", "canceled"];
    states.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.position - b.position);
    return v_flex().p(4).rounded(7).border_1().border_color(t.border).bg(t.popover)
      .children(states.map((s) => h_flex().id(`state-${s.id}`).h(26).px(8).gap(8).items_center().rounded(5).text_size(12)
        .cursor_pointer().hover((x) => x.bg(t.hover)).when(s.id === d.state.id, (e) => e.bg(t.selected))
        .on_click((_e, cx) => s.id === d.state.id ? (this.menu = null, cx.notify())
          : this.mutate("state", UPDATE, { id: d.id, stateId: s.id }, cx))
        .child(this.stateDot(s, t, 12)).child(s.name)));
  }

  comment(c, t) {
    return v_flex().id(`comment-${c.id}`).flex_none().gap(4).p(10).rounded(8).border_1().border_color(t.border)
      .when(Boolean(c.parent), (e) => e.ml(16))
      .child(h_flex().gap(8).text_size(11)
        .child(div().font_family(boldFamily()).font_bold().text_color(t.foreground).child(c.user?.name ?? c.botActor?.name ?? "Someone"))
        .child(div().text_color(t.dim).child(ago(c.createdAt))))
      .child(this.markdown(`comment-body-${c.id}`, c.body, t));
  }

  markdown(id, text, t) {
    return TextView.markdown(id, text || "").text_size(13).text_color(t.foreground).w_full().min_w(0)
      .scrollable(false).selectable(true).on_link_click((url) => this.browse(url));
  }

  // Comments in thread order: each top-level comment, then its replies.
  threads(nodes) {
    const sorted = [...nodes].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const out = [];
    for (const c of sorted.filter((c) => !c.parent)) out.push(c, ...sorted.filter((r) => r.parent?.id === c.id));
    return out;
  }

  renderDetail(t) {
    const d = this.detail;
    const header = h_flex().h(42).flex_none().px(8).gap(6).items_center().border_b(1).border_color(t.border)
      .child(h_flex().id("back").h(26).px(6).gap(4).items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.back(cx))
        .child(svg(icon("chevron-left")).size(14)).child("Issues"))
      .child(div().flex_1())
      .child(div().text_size(12).text_color(t.dim).child(this.issue))
      .when(Boolean(d), (e) => e
        .child(this.iconButton("copy-id", "copy", t, (cx) => { this.copy(d.identifier, cx); cx.notify(); }, 13))
        .child(this.iconButton("in-linear", "external", t, () => this.browse(d.url), 13)))
      .child(this.refreshButton(t, (cx) => this.loadDetail(this.issue, cx), this.detailLoading));
    if (!d) {
      return [header, div().p(16).text_color(this.detailError ? t.ansi1 : t.dim).child(this.detailError ?? `Loading ${this.issue}…`)];
    }
    const labels = d.labels?.nodes ?? [], children = d.children?.nodes ?? [], links = d.attachments?.nodes ?? [];
    const comments = this.threads(d.comments?.nodes ?? []);
    const stateOpen = this.menu === "state";
    const section = (label) => div().mt(6).text_size(11).text_color(t.muted).child(label);
    const subRow = (s, prefix) => h_flex().id(`sub-${s.identifier}`).h(26).px(6).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((x) => x.bg(t.hover)).on_click((_e, cx) => this.open(s.identifier, cx))
      .child(this.stateDot(s.state, t, 11))
      .child(div().flex_none().text_color(t.dim).child(prefix ?? s.identifier))
      .child(div().flex_1().min_w(0).truncate().child(s.title));
    const body = v_flex().id("linear-detail").absolute().inset_0().overflow_y_scroll().track_scroll(this.detailScroll).p(14).gap(10)
      .child(div().text_size(16).font_family(boldFamily()).font_bold().text_color(t.foreground).child(d.title))
      .child(h_flex().gap(6).flex_wrap().items_center()
        .child(this.pill("state-pill", t, [this.stateDot(d.state, t, 11), div().child(this.busy === "state" ? "Saving…" : d.state.name),
          svg(icon("chevron-down")).size(11).text_color(t.dim)], (cx) => { this.menu = stateOpen ? null : "state"; cx.notify(); }, stateOpen))
        .when(Boolean(PRIORITY[d.priority]), (e) => e.child(this.pill("priority-pill", t, [this.priority(d.priority, t)])))
        .child(this.pill("assignee-pill", t, [svg(icon("user")).size(11).text_color(t.dim),
          div().text_color(d.assignee ? t.foreground : t.dim).child(d.assignee?.name ?? "Unassigned")]))
        .when(Boolean(d.project), (e) => e.child(this.pill("project-pill", t, [div().text_color(t.muted).child(d.project.name)])))
        .when(Boolean(d.cycle), (e) => e.child(this.pill("cycle-pill", t, [div().text_color(t.muted).child(`Cycle ${d.cycle.number}`)])))
        .children(labels.map((l, i) => this.pill(`label-${i}`, t, [div().size(7).rounded_full().bg(hex(l.color, t.dim)), div().child(l.name)]))))
      .when(stateOpen, (e) => e.child(this.stateMenu(d, t)))
      .child(this.startRow(d, t))
      .when(Boolean(this.note), (e) => e.child(div().text_size(11).text_color(t.ansi1).child(this.note)))
      .when(Boolean(this.copied), (e) => e.child(div().text_size(11).text_color(t.muted).child(`Copied ${this.copied}`)))
      .child(div().h(1).bg(t.border))
      .child(d.description ? this.markdown("description", d.description, t) : div().text_color(t.dim).child("No description"))
      .child(div().text_size(11).text_color(t.dim).child(`Opened by ${d.creator?.name ?? "someone"} · ${ago(d.createdAt)} · updated ${ago(d.updatedAt)}`))
      .when(Boolean(d.parent), (e) => e.child(section("Parent")).child(subRow(d.parent)))
      .when(children.length > 0, (e) => e.child(section(`Sub-issues · ${children.filter((c) => c.state.type === "completed").length}/${children.length}`))
        .children(children.map((c) => subRow(c))))
      .when(links.length > 0, (e) => e.child(section("Links")).children(links.map((a, i) => h_flex().id(`link-${i}`).h(26).px(6).gap(8)
        .items_center().rounded(6).cursor_pointer().hover((x) => x.bg(t.hover)).on_click(() => this.browse(a.url))
        .child(svg(icon(/github\.com/.test(a.url) ? "github" : "external")).size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().child(a.title || a.url)))))
      .child(section(`Comments · ${comments.length}`))
      .children(comments.map((c) => this.comment(c, t)))
      .child(Textarea.new(this.composer).id("composer").w_full().h(84).px(10).py(7).rounded(8).border_1().border_color(t.border)
        .bg(t.input ?? t.background).text_size(12).text_color(t.foreground))
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1())
        .child(this.busy === "comment" ? div().text_size(12).text_color(t.muted).child("Posting…")
          : this.button("post-comment", "Comment", t, { primary: true, enabled: Boolean(this.composer.value().trim()),
            onClick: (cx) => this.mutate("comment", COMMENT, { issueId: d.id, body: this.composer.value().trim() }, cx) })));
    return [header, div().flex_1().min_h(0).relative().child(body).child(Scrollbar.vertical("linear-detail").absolute().inset_0())];
  }

  // Another mod (or the Stop hook) may ask for an issue by shared "linear.focus" { tab?, identifier, at }.
  takeFocus(cx) {
    const f = shared("linear.focus");
    if (!f || f.at === this.focusAt || Date.now() - f.at > 30000) return;
    const mine = props()?.pane ? panes().find((p) => p.pane === props().pane)?.tab : null;
    if (mine && f.tab && f.tab !== mine) return;
    this.focusAt = f.at;
    const wanted = [...new Set(f.identifiers ?? [f.identifier])].filter(Boolean);
    if (wanted.length === 1) { this.open(wanted[0], cx); return; }
    if (!wanted.length) return;
    // Several named: list them together at the top, each as it loads.
    if (this.issue) this.back(cx);
    const request = { ids: wanted, items: {}, at: f.at };
    this.mentioned = request;
    this.scroll.scroll_to_item(0);
    for (const id of wanted) {
      const known = [...this.active, ...this.done, ...this.branchIssues].find((i) => i.identifier === id);
      if (known) { request.items[id] = known; continue; }
      cx.spawn(async (cx) => {
        const issue = (await linear(ONE_QUERY, { id }).catch(() => null))?.issue;
        if (this.mentioned !== request) return;
        request.items[id] = issue ?? { missing: true };
        cx.notify();
      });
    }
    cx.notify();
  }

  // The issues the agent named, pinned above the rest until dismissed.
  mentionedGroup(t) {
    const m = this.mentioned;
    return v_flex().flex_none().gap(6).pb(6).border_b(1).border_color(t.border)
      .child(h_flex().px(4).h(22).flex_none().gap(6).items_center().text_size(11).text_color(t.accent)
        .child(`Named by the agent · ${m.ids.length}`)
        .child(div().flex_1())
        .child(div().id("mentioned-clear").px(6).h(20).flex().items_center().rounded(5).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.mentioned = null; cx.notify(); }).child("Dismiss")))
      .children(m.ids.map((id) => {
        const i = m.items[id];
        if (i && !i.missing) return this.card(i, t, false);
        return h_flex().id(`mentioned-${id}`).h(34).flex_none().px(10).gap(8).items_center().rounded(8).border_1().border_color(t.border)
          .text_color(t.dim).child(div().font_family(boldFamily()).font_bold().child(id))
          .child(i?.missing ? "not found" : svg(icon("spinner")).size(12).spin(900));
      }));
  }

  render(cx) {
    if (this.copied && !this.copyTimer) {
      this.copyTimer = true;
      cx.timer.after(2000, (cx) => { this.copied = null; this.copyTimer = false; cx.notify(); });
    }
    const t = theme();
    return v_flex().id("linear").size_full().min_h(0).overflow_hidden().bg(t.background)
      .font_family(settings().font_family ?? "JetBrains Mono").text_color(t.foreground).text_size(13)
      .children(this.issue ? this.renderDetail(t) : this.renderList(t));
  }
}
