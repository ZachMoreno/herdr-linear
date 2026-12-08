// Toggles the Linear panel as a right pane of the shown tab, then closes itself.
// Bound to a key with "mod.open:linear-toggle"; it never draws anything.
import { View, div } from "gpui-kit";
import { panes, focused, run, closeOverlay, props } from "herdr";
export default class LinearToggle extends View {
  init() {
    const overlay = props()?.overlay;
    if (!overlay) return; // herdr-app check, or shown outside mod.open
    const tab = focused()?.tab, open = panes().find((p) => p.tab === tab && p.mod === "linear");
    if (open) run("pane.close", { pane: open.pane });
    else run("pane.split", { direction: "right", mod: "linear" });
    closeOverlay(overlay);
  }
  render() { return div(); }
}
