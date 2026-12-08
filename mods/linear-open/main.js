// Opens Linear beside the agent that named issues, and points it at them.
// claude-stop-hook.py writes the request, then runs `herdr-app do mod.open --name linear-open`.
// It never draws anything and closes itself at once.
import { View, div } from "gpui-kit";
import { panes, focused, run, closeOverlay, props, readTextFile, setShared, home } from "herdr";

const REQUEST = () => `${home()}/.local/state/herdr-linear/request.json`;

export default class LinearOpen extends View {
  init(_props, cx) {
    const overlay = props()?.overlay;
    if (!overlay) return; // herdr-app check, or shown outside mod.open
    cx.spawn(async (cx) => {
      try {
        const req = JSON.parse(await readTextFile(REQUEST()));
        const agent = panes().find((p) => p.terminal === req.terminal);
        if (!agent || Date.now() - req.at > 60000 || !req.issues?.length) return;
        setShared("linear.focus", { tab: agent.tab, identifiers: req.issues, at: Date.now() });
        if (panes().some((p) => p.tab === agent.tab && p.mod === "linear")) return;
        // Splitting focuses the new pane, a moment later: give the keyboard back to whoever had it.
        const had = focused()?.pane;
        run("pane.split", { pane: agent.pane, direction: "right", mod: "linear" });
        for (let i = 0; had && i < 10; i++) {
          await cx.sleep(100);
          if (focused()?.pane !== had) run("pane.focus", { pane: had });
        }
      } catch {
        // No request, or a stale one: nothing to open.
      } finally {
        closeOverlay(overlay);
      }
    });
  }
  render() { return div(); }
}
