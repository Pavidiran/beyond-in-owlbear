// The box a reader runs in: a browser worker, separate from the panel. A reader gets the files of one
// monster source handed in and hands a search list and stat blocks out. It has no way to the panel's page,
// to Owlbear, to Beyond Relay or to browser storage. (A worker could still load things from the web by
// itself; the usual doors for that are closed below, but that is tidiness, not a guarantee.)
for (const k of ["fetch", "XMLHttpRequest", "WebSocket", "EventSource", "importScripts", "indexedDB", "caches", "BroadcastChannel"]) {
  try { Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false }); } catch { /* not on this browser */ }
}

let reader = null, seq = 0;
const waiting = new Map(); // file requests the panel has not answered yet
const filesOf = (address) => ({
  address, // what the DM entered for this source (or the name of the file they picked)
  json: (path = "") => new Promise((ok, fail) => { const n = ++seq; waiting.set(n, { ok, fail }); postMessage({ t: "file", n, path: String(path) }); }),
});

onmessage = async (ev) => {
  const m = ev.data || {};
  if (m.t === "file") { const w = waiting.get(m.n); waiting.delete(m.n); if (w) { if (m.ok) w.ok(m.data); else w.fail(new Error(m.error)); } return; }
  try {
    if (m.t === "load") {
      reader = (await import(m.file)).default;
      postMessage({ t: "done", n: m.n, ok: true, data: await reader.load(filesOf(m.address)) });
    } else if (m.t === "get") {
      postMessage({ t: "done", n: m.n, ok: true, data: await reader.get(m.id) });
    }
  } catch (e) {
    postMessage({ t: "done", n: m.n, ok: false, error: String((e && e.message) || e) });
  }
};
