/**
 * Load the new client when the server starts again with a new build, for
 * example after an update from the fleet page. The old client may not read
 * the answers of the new server.
 */
import { get } from "./api.js";
import { toast } from "./dom.js";
import { onEvent, state } from "./state.js";
import { Me } from "../api/types.js";

/** True when a text box of the page holds text that a reload loses. */
function typing(): boolean {
  return [...document.querySelectorAll("textarea")].some((t) => t.value.trim() !== "");
}

/** Compare the commit of the server with `commit` each time the WebSocket connects again. */
export function watchServerVersion(commit: string | null | undefined) {
  if (!commit) return;
  let wasOff = false;
  onEvent((e) => {
    if (e.type !== "connection") return;
    if (!state.connected) { wasOff = true; return; }
    if (!wasOff) return;
    wasOff = false;
    get("/api/me", Me).then((me) => {
      if (!me.server.commit || me.server.commit === commit) return;
      if (!typing()) { location.reload(); return; }
      commit = me.server.commit;
      toast(`the server runs cograph ${commit} now. Reload the page to use the new client.`, "error");
    }).catch(() => {});
  });
}
