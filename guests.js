// Guest players: people at the table whose character sheet is not on D&D Beyond. The modules in guests/
// each speak to one other site and hand over that player's finished rolls in one plain shape (see
// guests/README.md). This file offers them, remembers which ones the DM switched on (per browser), runs
// those, and checks every roll before anything else sees it. It knows nothing about Owlbear or the relay.
const STORE = "bio-guests"; // ids switched on in this browser
const BASE = new URL("./guests/", import.meta.url);
const V = new URL(import.meta.url).searchParams.get("v") || "";
const IDLE = { state: "idle", code: null, link: null, players: [], note: "", error: "" };
const KINDS = ["check", "save", "attack", "damage", "heal", "initiative", "roll"];
const SIDES = [4, 6, 8, 10, 12, 20, 100];

const running = new Map(); // id -> { guest, state, release }
const changeL = new Set(), rollL = new Set();
let offeredP = null, table = "Owlbear table", started = false;

const onIds = () => { try { const l = JSON.parse(localStorage.getItem(STORE) || "[]"); return Array.isArray(l) ? l.map(String) : []; } catch { return []; } };
const saveIds = (l) => { try { localStorage.setItem(STORE, JSON.stringify(l)); } catch {} };
const emit = () => { for (const cb of [...changeL]) try { cb(); } catch (e) { console.error(e); } };
export const onChange = (cb) => { changeL.add(cb); return () => changeL.delete(cb); };
export const onRoll = (cb) => { rollL.add(cb); return () => rollL.delete(cb); };

export function offered() {
  offeredP ??= fetch(new URL("index.json" + (V ? `?v=${V}` : ""), BASE)).then((r) => { if (!r.ok) throw new Error(`guest list: HTTP ${r.status}`); return r.json(); })
    .then((l) => (Array.isArray(l) ? l : []).filter((o) => o && /^[a-z0-9-]{1,30}$/.test(o.id) && /^[\w.-]+\.js$/.test(o.file))
      .map((o) => ({ id: o.id, name: String(o.name || o.id).slice(0, 30), file: o.file, site: String(o.site || ""), how: String(o.how || "").slice(0, 200) })))
    .catch((e) => { offeredP = null; throw e; });
  return offeredP;
}

export async function list() {
  const on = onIds();
  return (await offered()).map((o) => ({ id: o.id, name: o.name, site: o.site, how: o.how, on: on.includes(o.id), ...(running.get(o.id)?.state ?? IDLE) }));
}

const text = (v, n) => String(v ?? "").slice(0, n);
const num = (v) => (Number.isFinite(v) ? Math.round(v) : null);
// What a module reports about itself, cut down to the shape in guests/README.md.
function cleanState(s) {
  const players = (Array.isArray(s.players) ? s.players : []).slice(0, 12).filter((p) => p && p.name)
    .map((p) => ({ id: text(p.id, 80), name: text(p.name, 60), player: text(p.player, 60), cls: text(p.cls, 60), hp: num(p.hp), temp: num(p.temp) ?? 0, max: num(p.max),
                   conditions: (Array.isArray(p.conditions) ? p.conditions : []).slice(0, 21).map((c) => text(c, 40)).filter(Boolean), insp: p.insp === true,
                   ds: [0, 1].map((i) => Math.max(0, Math.min(3, num((p.ds || [])[i]) ?? 0))) }));
  return { state: ["idle", "starting", "open"].includes(s.state) ? s.state : "idle", code: s.code ? text(s.code, 40) : null, link: s.link ? text(s.link, 300) : null,
           players, note: text(s.note, 300), error: text(s.error, 300) };
}
// Only what the shape in guests/README.md allows gets through; anything else is dropped.
export function clean(id, r) {
  if (!r || typeof r !== "object" || !Number.isFinite(r.total) || !Array.isArray(r.dice)) return null;
  const dice = r.dice.slice(0, 40).filter((d) => d && SIDES.includes(d.sides) && Number.isInteger(d.value) && d.value >= 1 && d.value <= d.sides)
    .map((d) => (d.dropped === true ? { sides: d.sides, value: d.value, dropped: true } : { sides: d.sides, value: d.value }));
  if (!dice.length || dice.length !== Math.min(r.dice.length, 40) || !dice.some((d) => !d.dropped)) return null;
  const t = Date.parse(r.time);
  return {
    source: id, id: text(r.id, 80), time: Number.isFinite(t) ? new Date(t).toISOString() : new Date().toISOString(), char: text(r.char, 80),
    name: text(r.name, 60) || "Guest", player: text(r.player, 60),
    kind: KINDS.includes(r.kind) ? r.kind : "roll", what: text(r.what, 60) || "Roll", dice,
    modifier: Number.isFinite(r.modifier) ? Math.round(r.modifier) : 0, total: Math.round(r.total),
    mode: r.mode === "advantage" || r.mode === "disadvantage" ? r.mode : null, crit: r.crit === true,
    damage: r.damage ? text(r.damage, 20) : null, text: text(r.text, 120),
  };
}

async function begin(o) {
  if (running.has(o.id)) return;
  const slot = { guest: null, state: { ...IDLE, state: "starting" }, release: null };
  running.set(o.id, slot);
  emit();
  try {
    // One tab only: a second Owlbear tab of the same browser would open the same session twice.
    if (navigator.locks) {
      const got = await new Promise((res) => {
        navigator.locks.request(`bio-guest-${o.id}`, { ifAvailable: true }, (lock) => {
          if (!lock) { res(false); return undefined; }
          res(true);
          return new Promise((r) => { slot.release = r; });
        }).catch(() => res(true));
      });
      if (!got) { slot.state = { ...IDLE, note: "Runs in another Owlbear tab of this browser." }; emit(); return; }
    }
    const mod = await import(new URL(o.file + (V ? `?v=${V}` : ""), BASE));
    slot.guest = mod.create({
      onState: (s) => { if (running.get(o.id) === slot) { slot.state = cleanState(s || {}); emit(); } },
      onRoll: (r) => { const c = clean(o.id, r); if (c) for (const cb of [...rollL]) try { cb(c); } catch (e) { console.error(e); } },
      log: (t) => console.log(`[guests] ${t}`),
    });
    await slot.guest.start(table);
  } catch (e) {
    slot.release?.();
    slot.state = { ...IDLE, error: e.message };
    slot.guest = null;
    emit();
  }
}

async function stop(id) {
  const slot = running.get(id);
  if (!slot) return;
  running.delete(id);
  try { await slot.guest?.end(); } catch (e) { console.error(e); }
  slot.release?.();
  emit();
}

// Switching a module off ends its session on the other site; a reload of the page does not.
export async function setOn(id, on) {
  const o = (await offered()).find((x) => x.id === id);
  if (!o) throw new Error("That guest module is no longer offered");
  const ids = onIds().filter((x) => x !== id);
  if (on) ids.push(id);
  saveIds(ids);
  if (!started) { emit(); return; }
  if (on) await begin(o); else await stop(id);
}

// Called once by the page that hosts the guests (the DM's background page): starts what is switched on.
export async function run(tableName) {
  if (tableName) table = String(tableName).slice(0, 60);
  started = true;
  const on = onIds();
  for (const o of await offered()) if (on.includes(o.id)) begin(o);
}
