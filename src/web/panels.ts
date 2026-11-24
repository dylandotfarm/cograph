/**
 * The smaller tabs: the changes of a thread, the asset store, the merge queue,
 * exports, and the team.
 */
import { h, clear, act, toast, box, ago } from "./dom.js";
import { get, post, mediaUrl } from "./api.js";
import { state, onEvent, currentThread } from "./state.js";
import { selectThread } from "./main.js";
import { colorDiff } from "./review.js";
import { listTargets } from "../format/timeline.js";
import { targetLabel } from "../format/types.js";

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ------------------------------------------------------------ changes

export function mountChanges(el: HTMLElement): () => void {
  let disposed = false;
  const load = async () => {
    const t = currentThread();
    const changes = await get(`/api/projects/${state.projectId}/changes${t ? `?thread=${t.id}` : ""}`);
    const diff = t ? await get(`/api/threads/${t.id}/diff`).catch(() => null) : null;
    if (disposed) return;
    const patch = h("pre.diff", { hidden: true }, diff ? colorDiff(diff.patch) : []);
    clear(el, h("div.scroll", null,
      t ? box(`branch ${t.branch} against its base`, diff ? [
        diff.log ? h("pre.stat", null, diff.log) : h("div.dim", null, "no commits yet"),
        diff.dirty ? h("div", null, h("b", null, "not committed: "), h("pre.stat", null, diff.dirty)) : null,
        h("pre.stat", null, diff.stat || "no diff"),
        diff.patch ? h("button.small", { onclick: () => { patch.hidden = !patch.hidden; } }, "show the diff") : null, patch,
      ] : h("div.dim", null, "the worktree is gone")) : null,
      box(t ? "change log of this thread" : "change log of the project", changes.length ? h("table.log", null,
        h("tr", null, h("th", null, "when"), h("th", null, "who"), h("th", null, "kind"), h("th", null, "why"), h("th", null, "files")),
        changes.map((c: any) => h("tr", null,
          h("td.dim", null, ago(c.created)), h("td", null, c.author), h("td", null, c.kind),
          h("td", null, c.reason, c.note_id ? h("div.dim", null, `answers ${c.note_id.split(",").map((x: string) => x.slice(0, 8)).join(", ")}`) : null, c.script ? h("div.dim", null, `script: ${c.script}`) : null),
          h("td.dim", null, c.files.map((f: any) => f.path).join(", "))))) : h("div.dim", null, "no change records yet"))));
  };
  const off = onEvent((e) => { if (e.type === "change" && e.projectId === state.projectId) load(); });
  load().catch((e) => toast(e.message, "error"));
  return () => { disposed = true; off(); };
}

// ------------------------------------------------------------ assets

export function mountAssets(el: HTMLElement): () => void {
  let disposed = false;
  const chosen = new Set<string>();
  const load = async () => {
    const assets = await get(`/api/projects/${state.projectId}/assets`);
    if (disposed) return;
    const unused = assets.filter((a: any) => a.branches.length === 0);
    const total = assets.reduce((n: number, a: any) => n + a.size, 0);
    const t = currentThread();
    const fileInput = h("input", { type: "file", multiple: true, style: { display: "none" } }) as HTMLInputElement;
    fileInput.addEventListener("change", async () => {
      for (const f of Array.from(fileInput.files ?? [])) {
        const r = await act(async () => {
          const res = await fetch(`/api/projects/${state.projectId}/assets?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f, headers: { "content-type": "application/octet-stream" } });
          const j = await res.json();
          if (!res.ok) throw new Error(j.error);
          return j;
        });
        if (r && t) {
          const text = prompt(`What should the agent of "${t.title}" do with ${f.name}? (optional)`, "") ?? "";
          await act(() => post(`/api/threads/${t.id}/give-asset`, { hash: r.hash, name: f.name, text }));
        }
      }
      toast(t ? "uploaded, and the thread agent was told" : "uploaded to the store");
      load();
    });
    clear(el, h("div.scroll", null,
      box(`project asset store · ${assets.length} files · ${size(total)}`, [
        h("p.dim", null, "The store keeps one copy of each binary file by its SHA-256. Git holds only assets.json. cograph never removes a file by itself."),
        h("div.btns", null,
          state.me?.role !== "reviewer" ? h("button", { onclick: () => fileInput.click() }, t ? `+ upload and give to "${t.title}"` : "+ upload to the store") : null, fileInput,
          state.me?.role === "owner" ? h("button.danger", { disabled: chosen.size === 0, onclick: () => {
            if (!confirm(`Remove ${chosen.size} unused files from the store? This cannot be undone.`)) return;
            act(async () => { const r = await post(`/api/projects/${state.projectId}/cleanup`, { hashes: [...chosen] }); toast(`removed ${r.removed.length} files`); chosen.clear(); load(); });
          } }, `cleanup: remove ${chosen.size} selected`) : null,
          unused.length ? h("span.dim", null, ` ${unused.length} files (${size(unused.reduce((n: number, a: any) => n + a.size, 0))}) are not used on main or on a live branch`) : null),
        assets.length ? h("table.log", null,
          h("tr", null, h("th", null, ""), h("th", null, "name"), h("th", null, "size"), h("th", null, "hash"), h("th", null, "used by"), h("th", null, "from")),
          assets.map((a: any) => h(`tr${a.branches.length ? "" : ".unused"}`, null,
            h("td", null, a.branches.length === 0 && state.me?.role === "owner" ? h("input", { type: "checkbox", checked: chosen.has(a.hash), onchange: (e: Event) => { (e.target as HTMLInputElement).checked ? chosen.add(a.hash) : chosen.delete(a.hash); load(); } }) : null),
            h("td", null, /\.(png|jpe?g|webp|gif|svg)$/i.test(a.name) ? h("img.thumb", { src: mediaUrl(`/api/assets/${encodeURIComponent(a.hash)}`) }) : null, " ", h("a", { href: mediaUrl(`/api/assets/${encodeURIComponent(a.hash)}`), target: "_blank" }, a.name)),
            h("td.dim", null, size(a.size)),
            h("td.dim.mono", null, a.hash.slice(7, 19)),
            h("td", null, a.branches.length ? a.branches.map((b: any) => h("div", null, `${b.branch}: `, h("span.dim", null, b.path))) : h("span.dim", null, "unused")),
            h("td.dim", null, `${a.supplied_by} · ${ago(a.created)}`)))) : h("div.dim", null, "no assets yet"),
      ])));
  };
  const off = onEvent((e) => { if (e.type === "assets" && e.projectId === state.projectId) load(); });
  load().catch((e) => toast(e.message, "error"));
  return () => { disposed = true; off(); };
}

// ------------------------------------------------------------ the merge queue

export function mountMerge(el: HTMLElement): () => void {
  let disposed = false;
  const load = async () => {
    const merges = await get(`/api/projects/${state.projectId}/merges`);
    if (disposed) return;
    const title = (id: string) => state.threads.find((t) => t.id === id)?.title ?? id.slice(0, 8);
    clear(el, h("div.scroll", null, box("merge queue", [
      h("p.dim", null, "An approval puts a branch here. The queue merges one branch at a time, in the order of approval. A branch that conflicts gets a merge thread that combines the intent of both sides; a person approves its result."),
      merges.length ? h("table.log", null,
        h("tr", null, h("th", null, "when"), h("th", null, "thread"), h("th", null, "status"), h("th", null, "approved by"), h("th", null, "")),
        merges.map((m: any) => h("tr", null,
          h("td.dim", null, ago(m.created)),
          h("td", null, h("a", { href: "#", onclick: (e: Event) => { e.preventDefault(); selectThread(m.thread_id); } }, title(m.thread_id))),
          h(`td.mstatus.${m.status}`, null, m.status, m.commit_sha ? h("span.dim", null, ` ${m.commit_sha.slice(0, 8)}`) : null, m.message ? h("div.dim", null, m.message) : null),
          h("td", null, m.approved_by),
          h("td", null,
            m.merge_thread_id ? h("button.small", { onclick: () => selectThread(m.merge_thread_id) }, "open merge thread") : null,
            ["failed", "conflict"].includes(m.status) ? h("button.small", { onclick: () => act(() => post(`/api/merges/${m.id}/retry`), "queued again") }, "retry") : null)))) : h("div.dim", null, "The queue is empty."),
    ])));
  };
  const off = onEvent((e) => { if ((e.type === "merge" || e.type === "thread") && e.projectId === state.projectId) load(); });
  load().catch((e) => toast(e.message, "error"));
  return () => { disposed = true; off(); };
}

// ------------------------------------------------------------ exports

export function mountExport(el: HTMLElement): () => void {
  let disposed = false;
  (async () => {
    const t = currentThread();
    const src = await get(`/api/projects/${state.projectId}/source${t ? `?thread=${t.id}` : ""}`);
    if (disposed) return;
    const targets = listTargets(src.project);
    const link = (kind: string, target: string, label: string) => h("a.button.small", { href: mediaUrl(`/api/projects/${state.projectId}/export?kind=${kind}&target=${encodeURIComponent(target)}${t ? `&thread=${t.id}` : ""}`) }, label);
    clear(el, h("div.scroll", null, box(`exports from ${t ? `the thread "${t.title}"` : "main"}`, [
      h("p.dim", null, "Lottie plays a shot on the web and in apps. OpenTimelineIO (OTIO) opens a sequence or the edit in an editor, and the OTIO adapters convert it to FCPXML, AAF or EDL. Each export lists what it could not carry in the response header."),
      h("table.log", null, targets.map((x) => {
        const l = targetLabel(x);
        return h("tr", null, h("td", null, h("b", null, l)), h("td", null,
          x.kind === "shot" ? link("lottie", l, "⇩ Lottie") : [link("otio", l, "⇩ OTIO"), " ", link("edl", l, "⇩ EDL")]));
      })),
      h("p.dim", null, "Review notes export from the review tab, as OTIO markers with the drawings in the metadata."),
    ])));
  })().catch((e) => toast(e.message, "error"));
  return () => { disposed = true; };
}

// ------------------------------------------------------------ the team

export function mountTeam(el: HTMLElement): () => void {
  let disposed = false;
  const load = async () => {
    const users = await get("/api/users");
    const workers = await get("/api/workers").catch(() => []);
    if (disposed) return;
    const name = h("input.input", { placeholder: "name" }) as HTMLInputElement;
    const role = h("select.input", null, ["artist", "reviewer", "owner"].map((r) => h("option", { value: r }, r))) as HTMLSelectElement;
    const out = h("div");
    clear(el, h("div.scroll", null,
      box("team", [
        h("table.log", null, h("tr", null, h("th", null, "name"), h("th", null, "role"), h("th", null, "since")),
          users.map((u: any) => h("tr", null, h("td", null, u.name), h("td", null, u.role), h("td.dim", null, u.created.slice(0, 10))))),
        h("p.dim", null, "An owner manages members, skills, workers and cleanup. An artist starts threads, talks to agents, uploads files and writes notes. A reviewer writes notes and approves."),
        state.me?.role === "owner" ? h("div.form.inline", null, name, role, h("button.primary", { onclick: () => act(async () => {
          const r = await post("/api/users", { name: name.value.trim(), role: role.value });
          clear(out, h("div.token", null, `Login link for ${name.value} (shown once): `, h("code", null, `${location.origin}/?token=${r.token}`)));
          load();
        }) }, "+ add member")) : null,
        out,
      ]),
      box("render workers", [
        h("p.dim", null, "The server renders on its own machine. Another machine joins with: cograph worker --server <url> --token <owner token>"),
        workers.length ? h("table.log", null, workers.map((w: any) => h("tr", null, h("td", null, w.name), h("td.dim", null, JSON.stringify(w.info)), h("td.dim", null, ago(w.last_seen))))) : h("div.dim", null, "no remote workers yet"),
      ])));
  };
  load().catch((e) => toast(e.message, "error"));
  return () => { disposed = true; };
}
