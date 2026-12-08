# Linear

A pane that lists your Linear issues next to the focused worktree: grouped by workflow state, with this worktree's issue pinned on top and recently finished ones folded at the bottom. Click an issue for its full detail, including comments and a composer, and **Start** it: a new git worktree on the issue's branch, opened as a Herdr space with an agent working on it. `ctrl-shift-y` toggles it as a right pane. With the optional Claude Code hook, it opens beside an agent the moment the agent names issues.

## What you see

A mod pane (`pane.split {direction: "right", mod: "linear"}`) with two views.

**List**, top to bottom:

- **Header, 42px**, bottom border `border`: `N active` (12px, `muted`) and `N in progress` (11px, `working`) when nonzero; on the right a **Mine | Worktree** segmented switch (22px segments, 11px text, selected `selected` bg) and a 24px refresh icon button that spins while loading.
- **Named by the agent · N** (only after the hook names several issues): an `accent` 11px heading with **Dismiss**, then a card per issue (a spinner row while one loads, "not found" if Linear has none), over a bottom border.
- **This worktree's issues**: cards with the `accent` border and `raised` bg; the subline reads "this worktree".
- **Groups**: one per workflow state, a 20px heading (state dot, state name, count; 11px `muted`), ordered started, unstarted, triage, backlog, and within a type a later-named state first (In Review before In Progress).
- **Card**: radius 8, 1px `border`, 10×8 padding. A state dot (13px), the identifier (bold), the full title wrapping, a chevron. A subline (11px, `dim`): state name, priority (Urgent `ansi1`, High `ansi3`, else `dim`; none hidden), up to three labels (7px color dot + name). Click opens the detail.
- **Done recently · N**, a 28px toggle row with a chevron; rows of state dot, identifier, title, age.

**State dot**, from Linear's state color: backlog/triage a 1px ring, unstarted a 2px ring, started a 2px ring with a center dot, completed/canceled filled.

**Detail**, top to bottom:

- **Header, 42px**: "‹ Issues" back button, then right-aligned the identifier (`dim`), copy-identifier, open-in-Linear and refresh icon buttons.
- **Title**, 16px bold.
- **Pills** (24px, radius 6, 1px `border`): state (dot, name, caret; click opens a menu of the team's states in workflow order with the current one `selected`), priority, assignee (or "Unassigned", `dim`), project, `Cycle N`, labels.
- **Start row**: a split button, the primary "Start with Claude" plus a 26px caret, and Linear's branch name (`dim`). The caret menu: Start with Claude, Start with Codex, Start with a terminal, a divider, a "Move to In Progress" checkmark toggle (remembered), and Copy branch name. If a worktree on that branch exists, the row is instead **Open worktree** (or a disabled "This worktree" when it's the focused one) and its path. With no git repo focused it says to focus a pane in the repo. While working: a spinner and "Creating worktree…".
- Errors in `ansi1` 11px, and a transient "Copied …" in `muted`.
- The description as Markdown (`TextView.markdown`, selectable, links open in the browser), or "No description".
- "Opened by X · age · updated age".
- **Parent**, **Sub-issues · done/total**, and **Links** (attachments; GitHub icon for github.com) sections, each row clickable.
- **Comments · N**: cards (radius 8, 1px `border`) with author (bold) and age, then the body as Markdown; replies follow their parent, indented 16px.
- A comment `Textarea` (84px) and a primary **Comment** button, disabled while empty, "Posting…" while sending.

All text uses Herdr's font setting.

## How it behaves

- **Which repo:** the focused pane's folder (else `focused().cwd`, else the space's), on the space's machine. Looked at every 250ms from a timer: `render` must never call `cx.notify()`. A change mid-load re-runs the load once it finishes.
- **Data:** GraphQL through `bin/linear.py` (argv[1] is `{query, variables}`; prints `{data}` or `{error}`). The list is `viewer.assignedIssues` twice: active (types triage, backlog, unstarted, started; 100) and done (completed, canceled, `updatedAt > -P14D`; 25). Polls every 60s; an open detail every 30s.
- **This worktree's issue:** identifiers in the branch name (`eng-123-…`), any issue whose Linear `branchName` is the branch, and the `branch.<name>.herdr-issue` git config binding. Ones not in your lists are fetched by identifier.
- **Mine | Worktree:** Worktree shows only this worktree's issues. Default: Worktree in a linked worktree that has an issue, else Mine; a click is remembered per checkout.
- **State change:** `issueUpdate(stateId)`, then the detail and list reload. **Comment:** `commentCreate`, then it clears the box.
- **Start:** branch = Linear's `branchName` (else a slug of identifier and title). Path = `<worktrees.directory from Herdr settings.json, default ~/.herdr/worktrees>/<main checkout's folder name>/<slug(branch)>`. An existing local branch is checked out as-is; otherwise `git fetch origin <origin/HEAD's branch>` and `git worktree add -b <branch> <path> FETCH_HEAD`. It sets `branch.<branch>.herdr-issue`, then `space.new {folder, machine, tab: identifier, argv: agent.run, task}`, where the agent comes from `knownAgents()` by key (`claude`, `codex`) and `task` names the issue, its URL, and asks the agent to read it and its comments first. A missing agent falls back to a terminal with a note. Then, if enabled and the issue isn't started or done, it moves to the team's first `started` state.
- **Open worktree:** selects the space whose folder is that path, else makes one.
- **Agent named issues:** `linear-open` sets shared `linear.focus` `{tab, identifiers, at}`. A Linear copy in that tab (or any, if it can't tell), polling every 250ms, opens the detail for one identifier, or for several goes back to the list and pins them under "Named by the agent". Requests older than 30s are ignored.
- **Commands:** `linear.refresh` and `linear.back` can be bound in `keys.json`.

## Built from

- `mods/linear/`: the pane. `herdr`: `spaces`, `panes`, `focused`, `exec`, `theme`, `window`, `settings`, `appHome`, `home`, `run`, `knownAgents`, `readTextFile`, `shared`, `props`, `nextCommand`. `gpui-base`: `v_flex`, `h_flex`, `Scrollbar`, `ScrollHandle`, `TextView`, `Textarea`, `TextareaState`. Spinners are `svg(spinner).spin(900)`. Lucide SVG icons in the folder.
- `mods/linear/bin/linear.py`: the helper. `LINEAR_API_KEY` from the environment, else `bash -ic 'printf "\n%s" "$LINEAR_API_KEY"'` (last line). Sends the key raw in `Authorization` (no `Bearer`). 401/403 report a rejected key.
- `mods/linear-toggle/`: `mod.json` overlay `{kind: "popup", width: 1, height: 1}`. Bound to `mod.open:linear-toggle`; closes a `linear` pane in the focused tab or splits one in on the right, then `closeOverlay`.
- `mods/linear-open/`: the same invisible overlay. Reads `~/.local/state/herdr-linear/request.json` (`{terminal, issues, at}`), finds the pane showing that terminal, sets `linear.focus`, splits Linear beside it if its tab has none, and hands keyboard focus back (`pane.focus`, retried for a second).
- `mods/linear-open/claude-stop-hook.py`: a Claude Code `Stop` hook. Inside a Herdr terminal (`HC_TERMINAL_ID`) it reads the turn's last assistant text, matches `linear.app/<workspace>/issue/<ID>` links and bare `KEY-123` whose key is one of the workspace's teams (fetched through the helper, cached a day in `teams.json`), keeps them in the order named, and, if the set differs from the last one for that terminal (`seen.json`), writes the request and runs `herdr-app do mod.open --name linear-open` detached. Prints nothing, always exits 0.
- `keys.json`: `"ctrl-shift-y": "mod.open:linear-toggle"`.

## Watch out

- `cx.notify()` inside `render` throws and freezes the pane on its last good frame. Do shared-state and focus checks from a timer.
- `herdr-app check` runs `init` with `props()` null: the invisible launchers return early without `props().overlay`.
- A `pane.split` focuses the new pane after the command returns, so a single `pane.focus` right after it loses.
- Herdr's bundled JetBrains Mono draws no bold in mods; bold text uses `JetBrainsMono Nerd Font` when the font setting is JetBrains Mono.
- Linear's `started` type covers both In Progress and In Review: group by state name, not type.
- The helper runs on this computer even for remote spaces; git runs on the space's machine.
- The hook is Claude Code only.

## Done when

- `herdr-app check` passes for all three mods.
- `ctrl-shift-y` opens Linear on the right with your issues grouped by state; again closes it.
- In a worktree whose branch names an issue, that issue is pinned on top and the switch starts on Worktree.
- Clicking an issue shows its detail; changing its state and posting a comment both show after a reload.
- Start with Claude makes the worktree, opens a space with Claude on the issue, and moves the issue to In Progress; the button then reads Open worktree.
- With the hook installed, a reply naming one issue opens its detail beside the agent; naming several lists them all under "Named by the agent", and typing focus stays in the agent's terminal.
