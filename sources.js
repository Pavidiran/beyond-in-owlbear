// Monster sources beside D&D Beyond. The DM switches sources on in the gear settings (kept in this
// browser); the sources on offer come with their reader in readers/index.json. A reader is a small add-on that understands one
// file format and runs in its own worker (readers/box.js). Nothing here knows any format: this file
// fetches the source's files for the reader, keeps them in the browser, and checks what comes back.
const LS = "bio-sources";      // [{ id, name, reader, address }]
const CACHE = "bio-sources-v1";
const LOCAL = "https://local.invalid/"; // where a file picked from the computer is kept in the browser's cache
const LOAD_LIMIT = 180000;     // a reader that has not finished loading by then is stopped

let READERS = null;
const LIVE = new Map();        // source id -> { state: "loading" | "ready" | "error", list, error, files, worker, calls, ready }
let changed = () => {};
export const onChange = (fn) => { changed = fn; };

export function list() { try { const l = JSON.parse(localStorage.getItem(LS) || "[]"); return Array.isArray(l) ? l : []; } catch { return []; } }
const save = (l) => { try { localStorage.setItem(LS, JSON.stringify(l)); } catch {} };
export async function readers() {
  if (!READERS) READERS = await (await fetch(new URL("readers/index.json", location.href))).json();
  return READERS;
}
const hash = (s) => { let h = 5381; for (const c of s) h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return h.toString(36); };
const isLocal = (src) => src.address.startsWith("file:");

function checkAddress(address) {
  let u; try { u = new URL(address); } catch { throw new Error("That is not a web address"); }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && u.hostname === "localhost")) throw new Error("The address must start with https://");
  return /\.json$/i.test(u.pathname) || u.pathname.endsWith("/") ? u.href : `${u.href}/`;
}
const idOf = (reader, href) => hash(`${reader}|${href}`);
export function add({ name, reader, address }) {
  const href = checkAddress(String(address || "").trim());
  const src = { id: idOf(reader, href), name: String(name || "").trim().slice(0, 30) || new URL(href).hostname, reader, address: href };
  save([...list().filter((s) => s.id !== src.id), src]);
  start(src); changed();
  return src;
}
// The sources the extension offers: each reader in readers/index.json names the sources it is made for.
// A source is "on" when it is in this browser's list.
export async function offered() {
  const out = [];
  for (const r of await readers()) for (const s of r.sources || []) {
    let href; try { href = checkAddress(String(s.address || "").trim()); } catch { continue; }
    out.push({ id: idOf(r.id, href), name: String(s.name || r.name || "").trim().slice(0, 30) || new URL(href).hostname, reader: r.id, address: href });
  }
  const l = list(); let renamed = false; // a source switched on earlier carries the offered name
  for (const s of l) { const o = out.find((x) => x.id === s.id); if (o && o.name !== s.name) { s.name = o.name; renamed = true; } }
  if (renamed) save(l);
  return out;
}
export async function setOn(id, on) {
  if (!on) return remove(id);
  const s = (await offered()).find((x) => x.id === id);
  if (!s) throw new Error("That source is no longer offered");
  add(s);
}
export async function addFile({ name, reader, file }) {
  const text = await file.text();
  JSON.parse(text); // must at least be a data file
  const src = { id: hash(`${reader}|file:${file.name}`), name: String(name || "").trim().slice(0, 30) || file.name.replace(/\.json$/i, ""), reader, address: `file:${file.name}` };
  const cache = await caches.open(CACHE);
  await cache.put(`${LOCAL}${src.id}`, new Response(text, { headers: { "content-type": "application/json" } }));
  stop(src.id);
  save([...list().filter((s) => s.id !== src.id), src]);
  start(src); changed();
  return src;
}
export async function remove(id) {
  const src = list().find((s) => s.id === id);
  save(list().filter((s) => s.id !== id));
  stop(id);
  if (src) await forget(src, true);
  changed();
}
export async function reload(id) {
  const src = list().find((s) => s.id === id); if (!src) return;
  stop(id);
  await forget(src, false);
  start(src); changed();
}
async function forget(src, localToo) { // drop the stored copies of a source's files
  try {
    const cache = await caches.open(CACHE);
    if (isLocal(src)) { if (localToo) await cache.delete(`${LOCAL}${src.id}`); return; }
    for (const req of await cache.keys()) if (req.url.startsWith(src.address)) await cache.delete(req);
  } catch {}
}
function stop(id) { const live = LIVE.get(id); if (live && live.worker) live.worker.terminate(); LIVE.delete(id); }

// ------------------------------------------------------------------ files for a reader
let running = 0; const queue = [];
function slot() { return new Promise((go) => { const run = () => { running++; go(); }; if (running < 8) run(); else queue.push(run); }); }
function free() { running--; const next = queue.shift(); if (next) next(); }
function fileUrl(src, path) {
  if (isLocal(src)) { if (path) throw new Error("a single file has no other files beside it"); return `${LOCAL}${src.id}`; }
  if (/\.json$/i.test(src.address)) { if (path) throw new Error("a single file has no other files beside it"); return src.address; }
  const url = new URL(path, src.address).href;
  if (!url.startsWith(src.address)) throw new Error("a reader may only read files inside its source's folder");
  return url;
}
async function fileFor(src, path) {
  const url = fileUrl(src, path);
  let cache = null; try { cache = await caches.open(CACHE); } catch {}
  let res = cache ? await cache.match(url) : null;
  if (!res) {
    if (isLocal(src)) throw new Error("the file is no longer stored in this browser: add it again");
    await slot();
    try { res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" }); } catch { throw new Error(`${path || "the file"} could not be loaded (the host may not allow reading from another website)`); } finally { free(); }
    if (!res.ok) throw new Error(`${path || "the file"}: the host answered ${res.status}`);
    if (cache) try { await cache.put(url, res.clone()); } catch {}
  }
  return res.json();
}

// ------------------------------------------------------------------ running a reader
function call(live, msg) {
  return new Promise((ok, fail) => { const n = ++live.seq; live.calls.set(n, { ok, fail }); live.worker.postMessage({ ...msg, n }); });
}
function start(src) {
  let live = LIVE.get(src.id);
  if (live) return live;
  live = { state: "loading", list: [], error: "", files: 0, worker: null, calls: new Map(), seq: 0, ready: null };
  LIVE.set(src.id, live);
  live.ready = (async () => {
    const meta = (await readers()).find((r) => r.id === src.reader);
    if (!meta) throw new Error(`there is no reader called "${src.reader}"`);
    live.worker = new Worker(new URL("readers/box.js", location.href), { type: "module" });
    live.worker.onmessage = async (ev) => {
      const m = ev.data || {};
      if (m.t === "file") {
        try { const data = await fileFor(src, m.path); live.files++; live.worker.postMessage({ t: "file", n: m.n, ok: true, data }); if (live.state === "loading") changed(); }
        catch (e) { live.worker.postMessage({ t: "file", n: m.n, ok: false, error: e.message }); }
      } else if (m.t === "done") {
        const c = live.calls.get(m.n); live.calls.delete(m.n);
        if (c) { if (m.ok) c.ok(m.data); else c.fail(new Error(m.error)); }
      }
    };
    live.worker.onerror = (e) => { for (const c of live.calls.values()) c.fail(new Error(e.message || "the reader stopped")); live.calls.clear(); };
    const timer = setTimeout(() => { for (const c of live.calls.values()) c.fail(new Error("the reader took too long")); live.calls.clear(); }, LOAD_LIMIT);
    try {
      const raw = await call(live, { t: "load", file: new URL(`readers/${meta.file}`, location.href).href, address: isLocal(src) ? src.address.slice(5) : src.address });
      live.list = (Array.isArray(raw) ? raw : []).slice(0, 50000).map(cleanItem).filter((x) => x.id && x.name);
    } finally { clearTimeout(timer); }
  })().then(() => { live.state = "ready"; }, (e) => { live.state = "error"; live.error = e.message; if (live.worker) live.worker.terminate(); })
    .then(() => { if (LIVE.get(src.id) === live) changed(); });
  return live;
}
export function status(id) {
  const live = LIVE.get(id);
  if (!live) return { state: "idle", text: "not loaded yet" };
  if (live.state === "loading") return { state: "loading", text: live.files ? `loading (${live.files} file${live.files === 1 ? "" : "s"} so far)` : "loading" };
  if (live.state === "error") return { state: "error", text: `could not be read: ${live.error}` };
  const bad = live.list.filter((x) => x.error).length;
  return { state: "ready", text: `${live.list.length} monsters${bad ? `, ${bad} of them without a stat block` : ""}` };
}
export function startAll() { for (const src of list()) start(src); }

// ------------------------------------------------------------------ what comes back from a reader is checked
const text = (v, max) => (v == null ? "" : String(v).slice(0, max));
const whole = (v, lo, hi) => { const n = Number(v); return v != null && v !== "" && Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
const DICE = /^(\d{0,2})d(4|6|8|10|12|20|100)([+-]\d{1,4})?$/; // what Beyond Relay can roll
function cleanItem(x) {
  x = x && typeof x === "object" ? x : {};
  const name = text(x.name, 120);
  return { id: text(x.id, 200), name, lname: name.toLowerCase(), book: text(x.book, 24), cr: text(x.cr, 10), hp: whole(x.hp, 0, 99999), ac: whole(x.ac, 0, 99),
    init: whole(x.init, -30, 60), error: x.error ? text(x.error, 200) : "" };
}
function cleanPart(p) {
  if (typeof p === "string") return p.slice(0, 6000);
  if (p && typeof p === "object") {
    if (p.hit != null) { const n = whole(p.hit, -30, 60); return n == null ? text(p.hit, 20) : { hit: n }; }
    if (p.dice != null) {
      const d = text(p.dice, 30).replace(/\s+/g, "").toLowerCase(); const m = DICE.exec(d);
      return m && (m[1] === "" || (+m[1] >= 1 && +m[1] <= 40)) ? { dice: d, dmg: text(p.dmg, 20).replace(/[^a-z]/gi, "").toLowerCase() } : text(p.dice, 30);
    }
  }
  return "";
}
function cleanSheet(s, src) {
  s = s && typeof s === "object" ? s : {};
  const KEYS = ["STR", "DEX", "CON", "INT", "WIS", "CHA"];
  const abilities = KEYS.map((key, i) => {
    const a = (Array.isArray(s.abilities) ? s.abilities[i] : null) || {};
    const score = whole(a.score, 0, 99) ?? 10, mod = Math.floor((score - 10) / 2);
    return { key, score, mod, save: whole(a.save, -30, 60) ?? mod, prof: !!a.prof };
  });
  const book = text(s.book, 24);
  return {
    name: text(s.name, 120), source: `${src.name}${book ? ` · ${book}` : ""}`, url: null, legacy: false, cr: text(s.cr, 10), pb: whole(s.pb, 0, 20),
    ac: whole(s.ac, 0, 99) ?? "?", acNote: text(s.acNote, 200), hp: whole(s.hp, 0, 99999), hd: text(s.hd, 80), speed: text(s.speed, 200),
    init: whole(s.init, -30, 60) ?? abilities[1].mod, pp: whole(s.pp, 0, 99), senses: text(s.senses, 300), abilities,
    skills: (Array.isArray(s.skills) ? s.skills : []).slice(0, 40).map((k) => ({ name: text(k && k.name, 40), bonus: whole(k && k.bonus, -30, 60) })).filter((k) => k.name && k.bonus != null),
    groups: (Array.isArray(s.groups) ? s.groups : []).slice(0, 12).map((g) => ({ title: text(g && g.title, 40),
      items: (Array.isArray(g && g.items) ? g.items : []).slice(0, 80).map((it) => ({ name: text(it && it.name, 160),
        parts: (Array.isArray(it && it.parts) ? it.parts : []).slice(0, 600).map(cleanPart).filter((p) => p !== ""), recharge: whole(it && it.recharge, 2, 6) })) })).filter((g) => g.items.length),
  };
}

// ------------------------------------------------------------------ search and stat blocks for the panel
export const isOurs = (monsterId) => String(monsterId || "").startsWith("x:");
export function search(q) {
  const ql = String(q || "").trim().toLowerCase();
  const out = { items: [], loading: [], errors: [] };
  if (ql.length < 2) return out;
  for (const src of list()) {
    const live = start(src);
    if (live.state === "loading") { out.loading.push(src.name); continue; }
    if (live.state === "error") { out.errors.push(`${src.name}: ${live.error}`); continue; }
    for (const it of live.list) if (it.lname.includes(ql)) out.items.push({ id: `x:${src.id}:${it.id}`, name: it.name, lname: it.lname, cr: it.cr, legacy: false, locked: !!it.error, why: it.error, hp: it.hp, ac: it.ac, init: it.init, tag: `${src.name}${it.book ? ` · ${it.book}` : ""}` });
  }
  out.items.sort((a, b) => (a.locked - b.locked) || ((a.lname !== ql) - (b.lname !== ql)) || (!a.lname.startsWith(ql) - !b.lname.startsWith(ql)) || a.lname.localeCompare(b.lname));
  out.items = out.items.slice(0, 20);
  return out;
}
export async function get(monsterId) {
  const [, sid, ...rest] = String(monsterId).split(":");
  const src = list().find((s) => s.id === sid);
  if (!src) throw new Error("this monster's source is not set up in this browser (gear settings, Monster sources)");
  const live = start(src);
  await live.ready;
  if (live.state !== "ready") throw new Error(`${src.name} could not be read: ${live.error}`);
  return cleanSheet(await call(live, { t: "get", id: rest.join(":") }), src);
}
