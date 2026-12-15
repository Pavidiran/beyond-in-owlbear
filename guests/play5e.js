// A guest player whose sheet lives on play5e.net.
//
// play5e has an online play mode: the DM's device opens a session and shows a code, the player enters the
// code on their own sheet, and from then on everything the player does on the sheet is sent straight to the
// DM's device. This module is that DM's device. It opens the session, answers the player's sheet the way
// play5e's own DM table does, and hands every finished roll to whoever started it, in one plain shape that
// says nothing about play5e (see `roll` below). The player installs nothing and changes nothing.
//
// Everything here follows what play5e's own pages did in a test session on 2026-12-15 and what its script
// says; nothing is guessed. play5e is one person's free site and has no public interface for this, so a
// change on their side can stop it. The module then says what it saw instead of showing wrong rolls.
//
//   const guest = create({ onState, onRoll, onEvent, log });
//   await guest.start(name)   opens a session (or picks up the one still running) -> state "open" with a code
//   await guest.end()         ends it for good; the code stops working
//
//   state  { state: "idle" | "starting" | "open", code, link, players: [{ id, name, player, cls, hp, temp, max, conditions, insp, ds }], note, error }
//   roll   the one shape every guest module hands over; it is described in README.md beside this file

import { WORDS, HASH, TESTED } from "./play5e-words.js";

const SB_URL = "https://elchhyerrmenvgzgoyiv.supabase.co";
const SB_KEY = "sb_publishable_kt9Xs1gp84plE7pUj3Rtaw_qC7YeVtf"; // the site's public key, from its own script
const SB_LIB = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.116.0/+esm"; // the version the site uses
const JOIN = "https://play5e.net/?join=";
const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
const KEEP = "bio-play5e-session"; // the running session, so a reload keeps the same code
const BEAT = 120e3; // how often the site's DM table tells the server the session is still wanted
const SIGN = 60e3; // how often it renews its signed "I am the DM" note
const SKEW = 300e3; // how old or new a signed message may be
const MAX_SDP = 2e4;
const NAME_OK = /^[0-9a-zA-Z_*:.-]{1,80}$/;

// ---- small tools ----
const b64 = (buf) => {
  let s = "";
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64 = (t) => {
  const s = atob(t.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};
const signedBytes = (parts) => new TextEncoder().encode(JSON.stringify(parts.map((p) => (p === undefined ? null : p))));
const EC = { name: "ECDSA", namedCurve: "P-256" };
const ECS = { name: "ECDSA", hash: "SHA-256" };
const presenceParts = (topic, p) => ["presence", topic, p.peerId, p.userId, p.role, p.since, p.takeover === true, p.at];
const signalParts = (topic, m) => ["signal", topic, m.kind, m.from, m.userId, m.to, m.link ?? null, m.attempt ?? null, m.mode ?? null, m.sdp ?? null, m.reason ?? null, m.ts, m.nonce];

// ---- the short codes ----
const CODE = new Map();
WORDS.forEach((w, i) => { if (!CODE.has(w)) CODE.set(w, "~" + i.toString(36)); });
const packWord = (s) => CODE.get(s) ?? (/^[~^`]/.test(s) ? "`" + s : s);
function openWord(s) {
  const c = s.charAt(0);
  if (c === "`") return s.slice(1);
  if (c === "^") throw new Error("a code from the rules-content list arrived, which this module never agrees to");
  if (c !== "~") return s;
  const w = WORDS[parseInt(s.slice(1), 36)];
  if (w === undefined) throw new Error(`unknown short code ${s}`);
  return w;
}
const walk = (v, word) => {
  if (typeof v === "string") return word(v);
  if (Array.isArray(v)) return v.map((x) => walk(x, word));
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const key = word(k);
      if (x !== undefined && key !== "__proto__" && key !== "constructor" && key !== "prototype") out[key] = walk(x, word);
    }
    return out;
  }
  return v;
};
export const pack = (v) => walk(v, packWord);
export const unpack = (v) => walk(v, openWord);

// How the sheet words its rolls, as seen in the test session: "Strength", "Athletics", "Constitution save",
// "Battleaxe attack", "Battleaxe slashing damage", "Battleaxe slashing damage (crit)", "Second Wind healing",
// "Initiative"; with exhaustion the sheet adds " (exhaustion −N)". Anything else stays a plain roll.
const ABILITIES = ["Strength", "Dexterity", "Constitution", "Intelligence", "Wisdom", "Charisma"];
const SKILLS = ["Acrobatics", "Animal Handling", "Arcana", "Athletics", "Deception", "History", "Insight", "Intimidation", "Investigation",
  "Medicine", "Nature", "Perception", "Performance", "Persuasion", "Religion", "Sleight of Hand", "Stealth", "Survival"];
const DAMAGE = ["acid", "bludgeoning", "cold", "fire", "force", "lightning", "necrotic", "piercing", "poison", "psychic", "radiant", "slashing", "thunder"];
export function readLabel(text) {
  // The sheet adds why a roll was changed at the end of its name: "Strength (disadvantage: Poisoned)",
  // "Athletics (exhaustion −1)" (both seen). Those notes are not part of what was rolled.
  let label = String(text), m;
  for (let cut; (cut = label.replace(/ \((?:exhaustion [−-]\d+|(?:dis)?advantage: [^()]*)\)$/, "")) !== label;) label = cut;
  if (label === "Initiative") return { kind: "initiative", what: "Initiative" };
  if ((m = label.match(/^(.+) save$/)) && ABILITIES.includes(m[1])) return { kind: "save", what: m[1] };
  if ((m = label.match(/^(.+) attack$/))) return { kind: "attack", what: m[1] };
  if ((m = label.match(/^(.+) damage( \(crit\))?$/))) {
    const type = DAMAGE.find((d) => m[1].endsWith(" " + d)) ?? null;
    return { kind: "damage", what: type ? m[1].slice(0, -type.length - 1) : m[1], damage: type, crit: !!m[2] };
  }
  if ((m = label.match(/^(.+) healing$/))) return { kind: "heal", what: m[1] };
  if (ABILITIES.includes(label) || SKILLS.includes(label)) return { kind: "check", what: label };
  return { kind: "roll", what: label };
}

// What a roll's short form leaves out when it has the usual value (from the site's script).
const ROLL_USUAL = { mode: null, critical: false, fumble: false, note: null };
const timeOf = (t) => (/^[0-9a-z]{1,12}$/.test(t) ? new Date(parseInt(t, 36)).toISOString() : t);

// ---- this device's signing key (kept in the browser, never leaves it) ----
function keyStore() {
  return new Promise((done) => {
    try {
      const r = indexedDB.open("bio-play5e", 1);
      r.onupgradeneeded = () => r.result.createObjectStore("keys");
      r.onsuccess = () => done(r.result);
      r.onerror = r.onblocked = () => done(null);
    } catch { done(null); }
  });
}
const idb = (db, mode, run) => new Promise((done) => {
  try {
    const tx = db.transaction("keys", mode);
    const q = run(tx.objectStore("keys"));
    tx.oncomplete = () => done(q.result ?? null);
    tx.onerror = tx.onabort = () => done(null);
  } catch { done(null); }
});
async function deviceKey(userId) {
  const db = await keyStore();
  let pair = db && (await idb(db, "readonly", (s) => s.get("device:" + userId)));
  if (!pair?.privateKey) {
    pair = await crypto.subtle.generateKey(EC, false, ["sign", "verify"]);
    if (db) await idb(db, "readwrite", (s) => s.put(pair, "device:" + userId));
  }
  db?.close();
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  return { keyId: b64(await crypto.subtle.digest("SHA-256", raw)), publicKey: b64(raw), privateKey: pair.privateKey };
}

export function create({ onState = () => {}, onRoll = () => {}, onEvent = () => {}, log = () => {} } = {}) {
  let sb = null, me = null, key = null, session = null, channel = null, topic = "";
  let beatTimer = null, signTimer = null;
  const players = new Map(); // peerId -> { pc, dc, userId, name, player, parts }
  const seen = new Map(); // nonces already handled
  const keys = new Map(); // "user:keyId" -> the other device's public key
  const st = { state: "idle", code: null, link: null, players: [], note: "", error: "" };
  const tell = (change) => {
    Object.assign(st, change, { players: [...players.values()].filter((p) => p.name).map(view) });
    onState({ ...st });
  };

  async function sign(parts) {
    return { keyId: key.keyId, sig: b64(await crypto.subtle.sign(ECS, key.privateKey, signedBytes(parts))) };
  }
  async function checks(userId, keyId, parts, sig) {
    if (typeof userId !== "string" || typeof keyId !== "string" || typeof sig !== "string" || sig.length > 200) return false;
    const k = `${userId}:${keyId}`;
    if (!keys.has(k)) {
      keys.set(k, (async () => {
        const { data, error } = await sb.rpc("device_key", { p_user: userId, p_key_id: keyId });
        const row = !error && Array.isArray(data) ? data[0] : null;
        if (!row || row.revoked_at) return null;
        return crypto.subtle.importKey("raw", unb64(row.public_key), EC, false, ["verify"]).catch(() => null);
      })());
    }
    const pub = await keys.get(k);
    if (!pub) { keys.delete(k); return false; }
    return crypto.subtle.verify(ECS, pub, unb64(sig), signedBytes(parts)).catch(() => false);
  }

  async function announce() {
    if (!channel) return;
    const p = { peerId: me.peerId, userId: me.userId, role: "host", since: me.since, at: Date.now() };
    await channel.track({ ...p, ...(await sign(presenceParts(topic, p))) });
  }
  async function signal(msg) {
    const m = { ...msg, from: me.peerId, userId: me.userId, ts: Date.now(), nonce: crypto.randomUUID() };
    await channel.send({ type: "broadcast", event: "signal", payload: { ...m, ...(await sign(signalParts(topic, m))) } });
  }

  async function onSignal(m) {
    if (!m || typeof m !== "object" || m.kind !== "offer" || m.to !== me.peerId) return;
    if (typeof m.from !== "string" || !NAME_OK.test(m.from) || typeof m.link !== "string" || !NAME_OK.test(m.link)) return;
    if (typeof m.sdp !== "string" || m.sdp.length > MAX_SDP || typeof m.ts !== "number" || Math.abs(Date.now() - m.ts) > SKEW) return;
    if (typeof m.nonce !== "string" || seen.has(m.nonce)) return;
    if (!(await checks(m.userId, m.keyId, signalParts(topic, m), m.sig)) || seen.has(m.nonce)) return;
    seen.set(m.nonce, Date.now());
    if (seen.size > 2000) for (const [n, at] of seen) if (Date.now() - at > 2 * SKEW) seen.delete(n);
    log(`play5e: a sheet asks to connect (try ${m.attempt ?? "?"}, ${m.mode ?? "direct"})`);

    players.get(m.from)?.pc.close();
    const pc = new RTCPeerConnection({ iceServers: STUN });
    const dc = pc.createDataChannel("campaign", { negotiated: true, id: 0, ordered: true });
    const p = { pc, dc, userId: m.userId, name: "", player: "", characterId: "", sheet: {}, max: null, parts: new Map() };
    players.set(m.from, p);
    const gone = () => {
      if (players.get(m.from) !== p) return;
      players.delete(m.from);
      try { dc.close(); pc.close(); } catch {}
      if (p.name) log(`play5e: ${p.name} disconnected`);
      tell({});
    };
    dc.onmessage = (e) => { if (typeof e.data === "string") receive(p, e.data, gone); };
    dc.onclose = dc.onerror = gone;
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" || pc.connectionState === "closed") gone(); };
    try {
      await pc.setRemoteDescription({ type: "offer", sdp: m.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      await new Promise((done) => { // the answer goes out whole, once the ways to reach us are known
        if (pc.iceGatheringState === "complete") return done();
        const t = setTimeout(done, 2500);
        pc.addEventListener("icegatheringstatechange", () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); done(); } });
      });
      await signal({ kind: "answer", to: m.from, link: m.link, attempt: m.attempt, sdp: pc.localDescription.sdp });
    } catch (e) {
      log(`play5e: could not answer the sheet (${e.message})`);
      gone();
    }
  }

  const send = (p, msg) => { if (p.dc.readyState === "open") p.dc.send(JSON.stringify(pack(msg))); };

  function receive(p, text, gone) {
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!Array.isArray(m)) return;
    if (m[0] === "c") { // a long message arrives in pieces: ["c", id, piece number, pieces, text]
      const [, id, i, n, piece] = m;
      if (typeof id !== "string" || !Number.isInteger(i) || !Number.isInteger(n) || typeof piece !== "string" || n < 1 || n > 300 || i < 0 || i >= n) return;
      const got = p.parts.get(id) ?? { list: new Array(n), have: 0 };
      if (p.parts.size > 8 && !p.parts.has(id)) p.parts.clear();
      p.parts.set(id, got);
      if (got.list.length !== n || got.list[i] !== undefined) return;
      got.list[i] = piece;
      if (++got.have === n) { p.parts.delete(id); receive(p, got.list.join(""), gone); }
      return;
    }
    if (m[0] === "v") {
      // Both sides say their version first, and a sheet hangs up on any text but its own. The middle part
      // tells which word list it uses; that is the part this module depends on, so it is the part checked.
      const v = String(m[1]);
      if (v.split(".")[1] !== HASH) {
        tell({ note: `play5e changed how its sheets talk (version ${v}); this module needs an update before it can read rolls.` });
        log(`play5e: word list differs (sheet says ${v}, module knows ${TESTED})`);
        return gone();
      }
      if (v !== TESTED) tell({ note: `play5e changed its event wording since this module was tested (${v}); rolls are shown as they arrive.` });
      if (p.dc.readyState === "open") p.dc.send(JSON.stringify(["v", v]));
      return;
    }
    try { m = unpack(m); } catch (e) {
      log(`play5e: unreadable message (${e.message})`);
      if (m[0] === "q" && Number.isInteger(m[1])) p.dc.send(JSON.stringify(["r", m[1], 0, "unreadable"]));
      return;
    }
    if (m[0] === "q" && Number.isInteger(m[1])) {
      if (m[2] !== "hello") return send(p, ["r", m[1], 0, "unknown_request"]);
      const h = m[3] ?? {};
      p.name = String(h.cn ?? "Character").slice(0, 60);
      p.player = String(h.pn ?? "Player").slice(0, 60);
      p.characterId = String(h.c ?? "").slice(0, 80);
      // d: 0 = "I don't have your rules-content list", so the sheet sends names in full.
      send(p, ["r", m[1], 1, { name: me.name, rules: {}, shops: [], have: 0, d: 0 }]);
      log(`play5e: ${p.name} (${p.player}) joined`);
      tell({});
      return;
    }
    if (m[0] !== "n" || !Array.isArray(m[2])) return;
    if (m[1] === "b") { // a batch: [number, changes to the sheet, things that happened]
      const [seq, changes, events] = m[2];
      const before = JSON.stringify(view(p));
      // A change is [path, value]: the whole sheet comes with an empty path, later changes with the path of
      // the part that changed, e.g. ["hitPoints", "current"], ["conditions"], ["inspiration"] (seen in the
      // test sessions). Only the parts named in KEPT are kept; the rest of the sheet is not stored.
      for (const c of Array.isArray(changes) ? changes : []) {
        if (!Array.isArray(c) || !Array.isArray(c[0]) || c.length < 2) continue;
        const [path, value] = c;
        if (path.length === 0 && value && typeof value === "object") { for (const k of KEPT) if (k in value) p.sheet[k] = value[k]; }
        else if (KEPT.includes(path[0]) && path.length <= 3 && path.every((k) => typeof k === "string" || Number.isInteger(k))) {
          let at = p.sheet;
          for (const k of path.slice(0, -1)) { if (!at[k] || typeof at[k] !== "object") at[k] = {}; at = at[k]; }
          at[path[path.length - 1]] = value;
        }
      }
      if (typeof p.sheet.name === "string" && p.sheet.name) p.name = p.sheet.name.slice(0, 60);
      if (Array.isArray(events) && events.length) {
        send(p, ["n", "a", [seq, [], []]]); // "got them", as the site's DM table answers
        for (const ev of events) happened(p, ev);
      }
      if (before !== JSON.stringify(view(p))) tell({});
    }
  }

  // What the DM's party list gets about a connected character. The sheet sends what the player chose and
  // the state of play (hit points, conditions, inspiration, death saves, exhaustion); numbers the site works
  // out from its rules (armor class, passive scores, speed, the hit point maximum) are not sent. The maximum
  // arrives inside a healing or damage event, so it is unknown until the first one.
  const KEPT = ["name", "classes", "hitPoints", "conditions", "inspiration", "deathSaves", "exhaustion"];
  const readable = (id) => (/^[a-z]+(-[a-z]+)*$/.test(id) ? id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") : "Level");
  function view(p) {
    const s = p.sheet, h = s.hitPoints && typeof s.hitPoints === "object" ? s.hitPoints : {}, d = s.deathSaves && typeof s.deathSaves === "object" ? s.deathSaves : {};
    const conditions = (Array.isArray(s.conditions) ? s.conditions : []).filter((c) => typeof c === "string" && c).slice(0, 20);
    if (Number.isFinite(s.exhaustion) && s.exhaustion > 0) conditions.push(`Exhaustion ${s.exhaustion}`);
    return {
      id: p.characterId, name: p.name, player: p.player,
      cls: (Array.isArray(s.classes) ? s.classes : []).filter((c) => c && typeof c.classId === "string" && Number.isFinite(c.level)).map((c) => `${readable(c.classId)} ${c.level}`).join(" / "),
      hp: Number.isFinite(h.current) ? h.current : null, temp: Number.isFinite(h.temporary) ? h.temporary : 0, max: p.max,
      conditions, insp: s.inspiration === true,
      ds: [Number.isFinite(d.successes) ? d.successes : 0, Number.isFinite(d.failures) ? d.failures : 0],
    };
  }

  function happened(p, row) {
    if (!Array.isArray(row) || row.length < 5 || typeof row[0] !== "string" || !row[4] || typeof row[4] !== "object") return;
    const [kind, id, time, , payload] = row;
    const at = typeof time === "string" ? timeOf(time) : null;
    if (kind === "hp") {
      if (Number.isFinite(payload.max)) p.max = payload.max;
      tell({});
    }
    // A roll with no dice is the sheet's note about something done ("Used Second Wind"), not a roll.
    if (kind === "roll" && Array.isArray(payload.detail) && payload.detail.length && typeof payload.label === "string" && Number.isFinite(payload.total)) {
      const r = { ...ROLL_USUAL, ...payload };
      const dice = r.detail.filter((d) => d && Number.isFinite(d.die) && Number.isFinite(d.value))
        .map((d) => (d.dropped === true ? { sides: d.die, value: d.value, dropped: true } : { sides: d.die, value: d.value }));
      onRoll({
        source: "play5e", id: String(id), time: at, char: p.characterId, name: String(r.character ?? p.name), player: p.player,
        ...{ damage: null, crit: false }, ...readLabel(r.label), dice,
        modifier: Number.isFinite(r.modifier) ? r.modifier : 0, total: r.total,
        mode: r.mode === "advantage" || r.mode === "disadvantage" ? r.mode : null, text: r.label,
      });
    }
    onEvent({ source: "play5e", name: p.name, player: p.player, kind, time: at, payload });
  }

  async function start(name = "Game") {
    if (st.state !== "idle") return;
    tell({ state: "starting", error: "", note: "" });
    try {
      if (!sb) {
        const { createClient } = await import(SB_LIB);
        sb = createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "bio-play5e-auth" } });
      }
      let user = (await sb.auth.getSession()).data.session?.user;
      if (!user) { // the site's own "continue as a guest": no name, no email
        const { data, error } = await sb.auth.signInAnonymously();
        if (error || !data.user) throw new Error(`play5e did not allow a guest session: ${error?.message ?? "no answer"}`);
        user = data.user;
      }
      key = await deviceKey(user.id);
      const reg = await sb.from("device_keys").insert({ key_id: key.keyId, public_key: key.publicKey });
      if (reg.error && reg.error.code !== "23505") throw new Error(`play5e did not take this device's key: ${reg.error.message}`);
      me = { peerId: crypto.randomUUID(), userId: user.id, since: Date.now(), name: String(name).slice(0, 60) };

      let kept = null;
      try { kept = JSON.parse(localStorage.getItem(KEEP) ?? "null"); } catch {}
      session = null;
      if (kept && kept.userId === user.id && typeof kept.code === "string" && typeof kept.channel === "string") {
        const alive = await sb.rpc("beat_session", { p_code: kept.code, p_peer: me.peerId });
        if (!alive.error && alive.data === true) session = { code: kept.code, channel: kept.channel };
      }
      if (!session) {
        const { data, error } = await sb.rpc("open_session", { p_peer: me.peerId });
        const row = Array.isArray(data) ? data[0] : data;
        if (error || !row?.code || !row.channel) throw new Error(`play5e did not open a session: ${error?.message ?? "no code"}`);
        session = { code: row.code, channel: row.channel };
      }
      localStorage.setItem(KEEP, JSON.stringify({ ...session, userId: user.id }));

      topic = `session:${session.channel}`;
      const ch = sb.channel(topic, { config: { private: true, broadcast: { self: false }, presence: { key: me.peerId } } });
      await new Promise((done, fail) => {
        const t = setTimeout(() => fail(new Error("play5e's meeting point did not answer")), 20000);
        ch.on("broadcast", { event: "signal" }, ({ payload }) => { onSignal(payload).catch((e) => log(`play5e: ${e.message}`)); })
          .subscribe((s) => {
            if (s === "SUBSCRIBED") { clearTimeout(t); done(); }
            else if (s === "CHANNEL_ERROR" || s === "TIMED_OUT") { clearTimeout(t); fail(new Error(`play5e's meeting point refused (${s})`)); }
          });
      });
      channel = ch;
      await announce();
      signTimer = setInterval(() => announce().catch(() => {}), SIGN);
      beatTimer = setInterval(async () => {
        let r = null;
        try { r = await sb.rpc("beat_session", { p_code: session.code, p_peer: me.peerId }); } catch {}
        if (r && !r.error && r.data === false) { localStorage.removeItem(KEEP); down(); tell({ state: "idle", code: null, link: null, error: "The play5e session code ran out. Switch it off and on for a new code." }); }
      }, BEAT);
      const c = session.code;
      tell({ state: "open", code: c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c, link: JOIN + encodeURIComponent(c) });
    } catch (e) {
      down();
      tell({ state: "idle", code: null, link: null, error: e.message });
    }
  }

  function down() {
    clearInterval(beatTimer); clearInterval(signTimer); beatTimer = signTimer = null;
    for (const p of players.values()) { try { p.dc.close(); p.pc.close(); } catch {} }
    players.clear();
    if (channel) { channel.untrack().catch(() => {}); sb.removeChannel(channel); }
    channel = null;
  }

  async function end() {
    if (st.state !== "open") return;
    for (const p of players.values()) { try { send(p, ["n", "session-ended", null]); } catch {} }
    await new Promise((r) => setTimeout(r, 150));
    const code = session.code;
    down();
    localStorage.removeItem(KEEP);
    tell({ state: "idle", code: null, link: null });
    try { await sb.rpc("close_session", { p_code: code }); } catch {}
  }

  return { start, end, get state() { return { ...st }; } };
}
