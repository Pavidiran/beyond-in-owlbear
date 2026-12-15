// Shared between the panel (app.js) and the background page (bg.js).
export const NS = "com.pavi.beyond-in-owlbear";
export const KEYS = {
  cfg: `${NS}/config`,     // { campaignUrl, relayCode, monsterHidden }
  log: `${NS}/log`,        // last rolls, newest first
  battle: `${NS}/battle`,  // { round, turn, entries: [{ id, kind: "pc"|"npc", entityId?, monsterId?, name, init, hp?, maxHp?, ac?, bonus? }] }
  relay: `${NS}/relay`,    // { connected, note, campaignId, t }
  party: `${NS}/party`,    // { chars: [{ entityId, name, hp, max, temp, dead, stable }], t }  read from D&D Beyond by the relay
  guestParty: `${NS}/guest-party`, // { chars: [{ entityId, name, cls, hp, max, temp, conditions, insp, ds, dead, stable, source, player }], t }  characters from another site, connected right now
};
// A guest character's id in the room: never a D&D Beyond character number.
export const guestId = (source, char) => (char ? `guest:${source}:${char}` : "");
export const isGuest = (entityId) => String(entityId || "").startsWith("guest:");
// The connected guests of all switched-on modules (the list from guests.js), as party entries.
export const guestChars = (list) => (list || []).filter((g) => g.on && g.state === "open").flatMap((g) => (g.players || []).filter((p) => p.id)
  .map((p) => ({ entityId: guestId(g.id, p.id), name: p.name, cls: p.cls || "", hp: p.hp, max: p.max, temp: p.temp || 0, conditions: p.conditions || [], insp: !!p.insp,
                 ds: p.ds || [0, 0], dead: (p.ds || [])[1] >= 3, stable: (p.ds || [])[0] >= 3, source: g.name, player: p.player })));
export const POST_ROLL_MIN = "0.12.0"; // the Beyond Relay version that takes a finished roll ("post-roll")
export const verAtLeast = (v, min) => { const a = String(v || "0").split(".").map(Number), b = min.split(".").map(Number); for (let i = 0; i < 3; i++) { if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]; } return true; };
// The relay code shown in Beyond Relay is "<tunnel-subdomain>/<secret>". A full https/wss link is accepted too.
export function relayUrl(code) {
  const s = String(code || "").trim();
  const m = s.match(/([a-z0-9-]+)\.trycloudflare\.com.*?[?&]k=([A-Za-z0-9]+)/i) || s.match(/^([a-z0-9-]+)\/([A-Za-z0-9]+)$/i);
  return m && m[2] ? `wss://${m[1].toLowerCase()}.trycloudflare.com/?k=${m[2]}` : "";
}
export function cleanRelayCode(code) {
  const u = relayUrl(code); if (!u) return "";
  const m = u.match(/^wss:\/\/([a-z0-9-]+)\.trycloudflare\.com\/\?k=(.+)$/);
  return `${m[1]}/${m[2]}`;
}
// Address of a character sheet served by Beyond Relay (it fetches the real D&D Beyond sheet with the DM's
// login, so nobody signs in). The page keeps D&D Beyond's own path; the secret travels as ?k=.
export function relaySheetUrl(code, id) {
  const m = relayUrl(code).match(/^wss:\/\/([a-z0-9-]+\.trycloudflare\.com)\/\?k=(.+)$/);
  return m && /^\d+$/.test(String(id)) ? `https://${m[1]}/characters/${id}?k=${m[2]}` : "";
}
export const LOG_MAX = 25;
// Hidden rolls (sent to the DM only) never go into the room: the DM's background page keeps them in
// this browser's storage, which the panel (same site) reads.
export const HIDDEN_LOG = "bio-hidden-log";
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const campaignIdOf = (url) => { const m = String(url || "").match(/campaigns\/(\d+)/); return m ? m[1] : ""; };
export const emptyBattle = () => ({ round: 1, turn: 0, entries: [] });

// One relay message can hold several rolls (rare); each becomes one log line.
export function flattenRoll(roll) {
  return (roll.rolls || []).map((r, i) => {
    const d20 = (r.dice || []).find((x) => x.d === "d20" && x.v != null && x.kept !== false);
    return { id: roll.id + (i ? ":" + i : ""), t: roll.t, who: roll.who, entityId: roll.entityId, action: roll.action || "",
             monster: roll.entityType === "monster", hidden: !!roll.hidden,
             type: r.type || "roll", kind: r.kind || "", total: r.total, text: r.text || "", notation: r.notation || "",
             nat20: !!d20 && d20.v === 20, nat1: !!d20 && d20.v === 1 };
  });
}

// Highest initiative first; player characters before enemies on ties; keep the current turn pointer.
export function sortEntries(b) {
  const cur = b.entries[b.turn];
  b.entries.sort((x, y) => (y.init ?? -99) - (x.init ?? -99) || (x.kind === "pc" ? -1 : 1) - (y.kind === "pc" ? -1 : 1));
  b.turn = cur ? Math.max(0, b.entries.indexOf(cur)) : 0;
}

export function advanceTurn(b, dir) {
  const n = b.entries.length; if (!n) return;
  for (let i = 0; i < n; i++) {
    const was = b.turn;
    b.turn = (b.turn + dir + n) % n;
    if (dir > 0 && b.turn <= was && i === 0) b.round = (b.round || 1) + 1;
    if (dir < 0 && b.turn >= was && i === 0) b.round = Math.max(1, (b.round || 1) - 1);
    const e = b.entries[b.turn];
    if (!(e.kind === "npc" && e.hp <= 0)) return; // skip downed enemies
  }
}

export function describe(e) {
  const what = e.action && e.type && e.action.toLowerCase() !== e.type ? `${e.action} ${e.type}` : (e.action || e.type);
  return `${e.who}: ${what} ${e.total != null ? e.total : ""}`.trim();
}

// A guest player's roll (the shape in guests/README.md) in the two forms the rest needs. `roll` is what the
// relay sends for every D&D Beyond roll, so the roll log treats it the same. `post` is the relay message
// that puts it into D&D Beyond's game log. Names follow D&D Beyond's own rolls (seen in the relay's raw
// log): an ability's check or save is "str", "dex"…; skills, weapons and spells keep their name;
// initiative is the plain roll "Initiative". D&D Beyond gets the kept dice only, in the form its own
// rolls have; advantage is said in the name, because no real advantage roll has been seen to copy.
const ABBR = { Strength: "str", Dexterity: "dex", Constitution: "con", Intelligence: "int", Wisdom: "wis", Charisma: "cha" };
export function guestRoll(r, id) {
  const type = { check: "check", save: "save", attack: "to hit", damage: "damage", heal: "heal" }[r.kind] || "roll";
  const action = ((r.kind === "check" || r.kind === "save") && ABBR[r.what]) || r.what;
  const kept = r.dice.filter((d) => !d.dropped), dropped = r.dice.filter((d) => d.dropped).map((d) => d.value);
  const constant = r.total - kept.reduce((n, d) => n + d.value, 0); // so the numbers add up to what the player saw
  const sets = [];
  for (const d of kept) { const x = sets.find((y) => y.sides === d.sides); if (x) x.n++; else sets.push({ sides: d.sides, n: 1 }); }
  const sign = (n) => (n > 0 ? `+${n}` : n < 0 ? `${n}` : "");
  const text = kept.map((d) => d.value).join("+") + sign(constant) + (dropped.length ? ` (${r.mode || "kept"}; dropped ${dropped.join(", ")})` : "");
  const kind = r.crit ? "critical hit" : "";
  return {
    roll: { type: "roll", id, t: Date.parse(r.time) || Date.now(), who: r.name, entityId: guestId(r.source, r.char), entityType: "guest", action, userId: "", hidden: false,
            rolls: [{ type, kind: kind || r.mode || "", notation: sets.map((x) => `${x.n}d${x.sides}`).join("+") + sign(constant), total: r.total, text,
                      dice: r.dice.map((d) => ({ d: `d${d.sides}`, v: d.value, kept: !d.dropped })) }] },
    post: { type: "post-roll", rollId: id, name: r.name, action: action + (r.mode ? ` (${r.mode})` : ""), rollType: type, rollKind: kind,
            dice: kept.map((d) => ({ sides: d.sides, value: d.value })), modifier: constant, hidden: false },
  };
}
