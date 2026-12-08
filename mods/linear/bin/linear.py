#!/usr/bin/env python3
"""One Linear GraphQL request for the linear mod: argv[1] is {"query", "variables"}.
Prints {"data": ...} or {"error": "..."}. Reads LINEAR_API_KEY from the environment,
else from an interactive bash (where ~/.bashrc exports it); the mod never sees the key."""
import json, os, subprocess, sys, urllib.request, urllib.error

def key():
    k = os.environ.get("LINEAR_API_KEY", "").strip()
    if k:
        return k
    try:
        r = subprocess.run(["bash", "-ic", 'printf "\\n%s" "$LINEAR_API_KEY"'], capture_output=True,
                           text=True, timeout=10, stdin=subprocess.DEVNULL)
        return r.stdout.rsplit("\n", 1)[-1].strip()
    except Exception:
        return ""

def main():
    req = json.loads(sys.argv[1])
    k = key()
    if not k:
        return {"error": "No LINEAR_API_KEY. Export it in ~/.bashrc, then refresh."}
    body = json.dumps({"query": req["query"], "variables": req.get("variables") or {}}).encode()
    r = urllib.request.Request("https://api.linear.app/graphql", data=body,
                               headers={"Content-Type": "application/json", "Authorization": k})
    try:
        with urllib.request.urlopen(r, timeout=25) as res:
            out = json.load(res)
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return {"error": "Linear rejected LINEAR_API_KEY."}
        try:
            out = json.load(e)
        except Exception:
            return {"error": f"Linear request failed (HTTP {e.code})"}
    except Exception as e:
        return {"error": f"Linear unreachable: {e}"}
    if out.get("errors"):
        return {"error": "; ".join(x.get("message", "error") for x in out["errors"]), "data": out.get("data")}
    return {"data": out.get("data")}

if __name__ == "__main__":
    try:
        print(json.dumps(main()))
    except Exception as e:
        print(json.dumps({"error": str(e)}))
