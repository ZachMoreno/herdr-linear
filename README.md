# herdr-linear

A [Herdr](https://herdr.dev) desktop mod: your Linear issues in a pane beside your agents, with the issue's detail and a one-click **Start** that makes a worktree for it and hands it to an agent.

- The issues assigned to you, grouped by workflow state (In Review, In Progress, Todo, Backlog…). The focused worktree's issue is pinned on top, and issues finished in the last 14 days are folded at the bottom.
- **Mine | Worktree** filter: Worktree is the default inside a linked git worktree that has an issue.
- Click an issue for its detail: a state you can change, priority, assignee, project, cycle, labels, the description and comments as Markdown, sub-issues, links, and a box to post a comment.
- **Start with Claude** (or Codex, or a plain terminal): creates `~/.herdr/worktrees/<repo>/<branch>` on Linear's branch name for the issue, from the latest `origin` default branch, opens it as a new space with the agent told to work on the issue, and moves the issue to In Progress. When the worktree already exists, the button becomes **Open worktree**.
- `ctrl-shift-y` toggles it as a right pane.
- Optional: when a Claude Code agent names Linear issues (`ENG-123`, or a `linear.app/…/issue/ENG-123` link), the pane opens beside that agent: one issue opens its detail, and several are listed together at the top.

It talks to Linear through a small helper (`bin/linear.py`) that reads `LINEAR_API_KEY` from the environment or your `~/.bashrc`, so the mod itself never sees the key. It needs `python3` and `git`.

## Install

```sh
git clone https://github.com/ZachMoreno/herdr-linear
cp -r herdr-linear/mods/linear herdr-linear/mods/linear-toggle herdr-linear/mods/linear-open ~/.config/herdr-app/mods/
herdr-app check ~/.config/herdr-app/mods/linear
```

Make a personal API key in Linear (Settings → Security & access → Personal API keys) and export it, for example in `~/.bashrc`:

```sh
export LINEAR_API_KEY=lin_api_...
```

Then add the key to `~/.config/herdr-app/keys.json`, in `global`:

```json
"ctrl-shift-y": "mod.open:linear-toggle"
```

Or ask your agent to add it from this repo: Herdr's `AGENTS.md` tells it how to merge a mod's `keys.json`.

### Optional: open on issue mentions (Claude Code)

Add this to the `Stop` hooks in `~/.claude/settings.json`. If you already have a `Stop` array, add the object to it:

```json
"Stop": [
  { "hooks": [ { "type": "command", "command": "python3 ~/.config/herdr-app/mods/linear-open/claude-stop-hook.py", "timeout": 10 } ] }
]
```

Only your workspace's team keys count, so `UTF-8` or `ADR-0040` never match. Outside a Herdr terminal it does nothing.

## Build it yourself

[RECIPE.md](RECIPE.md) is the full brief: hand it to an agent with an empty folder.
