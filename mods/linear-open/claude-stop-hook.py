#!/usr/bin/env python3
"""Claude Code Stop hook: when the agent's last message names Linear issues
(ENG-123, or a linear.app/.../issue/ENG-123 link), open herdr's Linear pane beside
that agent: one issue opens its detail, several are listed together.
Only identifiers of your workspace's teams count, so UTF-8 or ADR-0040 never match.
No-op outside a herdr terminal. Never blocks the agent: prints nothing, exits 0.
Opens each set once per terminal, so a pane you closed stays closed until the
agent names something new.
"""
import json, os, re, subprocess, sys, time

STATE = os.path.expanduser("~/.local/state/herdr-linear")
HELPER = os.path.expanduser("~/.config/herdr-app/mods/linear/bin/linear.py")
TEAMS_MAX_AGE = 24 * 3600
URL = re.compile(r"linear\.app/[\w.-]+/issue/([A-Za-z][A-Za-z0-9]{0,9}-\d+)")
ID = re.compile(r"(?<![\w/-])([A-Z][A-Z0-9]{0,9})-(\d{1,6})(?![\w-])")


def last_message(hook):
    if hook.get("last_assistant_message"):
        return hook["last_assistant_message"]
    text = []
    try:
        with open(hook["transcript_path"]) as f:
            for line in f:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                content = (entry.get("message") or {}).get("content")
                if entry.get("type") == "user":
                    # A person's prompt starts a new turn; tool results don't.
                    if isinstance(content, str) or any(c.get("type") == "text" for c in content or []):
                        text = []
                elif entry.get("type") == "assistant" and isinstance(content, list):
                    text += [c["text"] for c in content if c.get("type") == "text"]
    except (KeyError, OSError):
        pass
    return "\n".join(text)


def team_keys():
    """The workspace's team keys, cached for a day."""
    path = os.path.join(STATE, "teams.json")
    try:
        cached = json.load(open(path))
        if time.time() - cached["at"] < TEAMS_MAX_AGE:
            return set(cached["keys"])
    except (OSError, ValueError, KeyError):
        cached = None
    try:
        r = subprocess.run([HELPER, json.dumps({"query": "{ teams(first: 100) { nodes { key } } }"})],
                           capture_output=True, text=True, timeout=8)
        keys = [t["key"] for t in json.loads(r.stdout)["data"]["teams"]["nodes"]]
        json.dump({"at": time.time(), "keys": keys}, open(path, "w"))
        return set(keys)
    except Exception:
        return set(cached["keys"]) if cached else set()


def main():
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal:
        return
    text = last_message(json.load(sys.stdin))
    if not text or not re.search(r"[A-Z]-\d", text):
        return
    os.makedirs(STATE, exist_ok=True)
    keys = team_keys()
    found = []  # (position, identifier), in the order the message names them
    for m in URL.finditer(text):
        found.append((m.start(), m.group(1).upper()))
    for m in ID.finditer(text):
        if m.group(1) in keys:
            found.append((m.start(), f"{m.group(1)}-{m.group(2)}"))
    issues = list(dict.fromkeys(i for _, i in sorted(found)))
    if not issues:
        return
    seen_path = os.path.join(STATE, "seen.json")
    try:
        seen = json.load(open(seen_path))
    except (OSError, ValueError):
        seen = {}
    if seen.get(terminal) == sorted(issues):
        return
    seen[terminal] = sorted(issues)
    json.dump(seen, open(seen_path, "w"))
    json.dump({"terminal": terminal, "issues": issues, "at": int(time.time() * 1000)},
              open(os.path.join(STATE, "request.json"), "w"))
    subprocess.Popen(["herdr-app", "do", "mod.open", "--name", "linear-open"],
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
