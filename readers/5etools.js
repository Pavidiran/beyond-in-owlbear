// Reader for monster data in the 5e.tools format: a data folder with an index.json (one file per book),
// or a single file such as an export from the 5e.tools Homebrew Builder.
// This file is also the worked example of a reader: see readers/README.md for what a reader must export.
// The copy rules below ("this monster is a copy of that one, with these changes") follow the 5e.tools
// site's own code (MIT licence, js/utils.js: DataUtil.generic.copyApplier and variableResolver).

const ABILS = ["str", "dex", "con", "int", "wis", "cha"];
const ABIL_NAME = { str: "Strength", dex: "Dexterity", con: "Constitution", int: "Intelligence", wis: "Wisdom", cha: "Charisma" };
const SKILL_ABIL = { athletics: "str", acrobatics: "dex", "sleight of hand": "dex", stealth: "dex", arcana: "int", history: "int",
  investigation: "int", nature: "int", religion: "int", "animal handling": "wis", insight: "wis", medicine: "wis", perception: "wis",
  survival: "wis", deception: "cha", intimidation: "cha", performance: "cha", persuasion: "cha" };
// Values a copy does not take over from its original unless it asks for them.
const NOT_INHERITED = new Set(["page", "otherSources", "referenceSources", "srd", "srd52", "basicRules", "basicRules2024", "reprintedAs",
  "hasFluff", "hasFluffImages", "hasToken", "tokenCredit", "tokenCustom", "foundryTokenScale", "altArt", "_versions"]);
const NOT_INHERITED_MONSTER = new Set([...NOT_INHERITED, "legendaryGroup", "environment", "soundClip", "variant", "dragonCastingColor", "familiar"]);
const ENTRY_PROPS = ["action", "bonus", "reaction", "trait", "legendary", "mythic", "variant", "spellcasting",
  "actionHeader", "bonusHeader", "reactionHeader", "legendaryHeader", "mythicHeader"];
const SIZE_ORDER = ["F", "D", "T", "S", "M", "L", "H", "G", "C", "V"];

let RAW = new Map();   // "name|source" (lower case) -> monster as stored in the file
let DONE = new Map();  // same key -> monster with its copy resolved
let TEMPLATES = [];

const key = (m) => `${m.name}|${m.source}`.toLowerCase();
const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const mod = (score) => Math.floor((Number(score) - 10) / 2);
const signed = (n) => (n >= 0 ? `+${n}` : `${n}`);

// ---------------------------------------------------------------- values worked out from others
function crNumber(cr) {
  if (cr == null || cr === "Unknown" || cr === "—") return 100;     // unknown
  if (cr.cr) return crNumber(cr.cr);
  const p = String(cr).trim().split("/").filter(Boolean);
  if (!p.length || p.length >= 3 || isNaN(p[0])) return 101;             // custom text
  if (p.length === 2) return isNaN(Number(p[1])) ? 101 : Number(p[0]) / Number(p[1]);
  return Number(p[0]);
}
function profBonus(cr) {
  const n = crNumber(cr);
  if (n === 100) return 0;
  if (n === 101 || n < 0) return null;
  return n < 5 ? 2 : Math.ceil(n / 4) + 1;
}
function shortName(m, title = false) {
  const prefix = m.isNamedCreature ? "" : title ? "The " : "the ";
  if (m.shortName === true) return prefix + m.name;
  if (m.shortName) return prefix + (!prefix && title ? titleCase(m.shortName) : m.isNamedCreature ? m.shortName : m.shortName.toLowerCase());
  const base = m.name.split(",")[0].replace(/(?:adult|ancient|young) \w+ (dragon|dracolich)/gi, "$1");
  return prefix + (m.isNamedCreature ? base.split(" ")[0] : base.toLowerCase());
}
const titleCase = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());

// Sums like "2 * 3 + 1": numbers, + - * / and nothing else (the site uses these for a few averages).
function sum(text) {
  const t = String(text).replace(/[^-+/*0-9.]+/g, "").match(/\d+\.?\d*|[-+*/]/g) || [];
  let i = 0;
  const num = () => { let sign = 1; while (t[i] === "-" || t[i] === "+") { if (t[i] === "-") sign = -sign; i++; } return sign * Number(t[i++] ?? 0); };
  const term = () => { let v = num(); while (t[i] === "*" || t[i] === "/") { const op = t[i++]; const r = num(); v = op === "*" ? v * r : v / r; } return v; };
  let v = term();
  while (i < t.length) { const op = t[i++]; const r = term(); v = op === "-" ? v - r : v + r; }
  return v;
}

// ---------------------------------------------------------------- the notation: {@tag text|more|display}
// Splits a text into plain pieces and "{@...}" pieces (a tag inside a tag stays inside its piece).
function splitTags(s) {
  const out = []; let i = 0, buf = "";
  while (i < s.length) {
    if (s[i] === "{" && s[i + 1] === "@") {
      let depth = 0, j = i;
      for (; j < s.length; j++) { if (s[j] === "{") depth++; else if (s[j] === "}" && !--depth) break; }
      if (j >= s.length) { buf += s.slice(i); break; }
      if (buf) { out.push(buf); buf = ""; }
      out.push(s.slice(i, j + 1)); i = j + 1;
    } else buf += s[i++];
  }
  if (buf) out.push(buf);
  return out;
}
function splitBars(s) { // "a|b|c", not splitting inside a nested tag
  const out = []; let depth = 0, buf = "";
  for (const c of s) { if (c === "{") depth++; else if (c === "}") depth--; if (c === "|" && !depth) { out.push(buf); buf = ""; } else buf += c; }
  out.push(buf);
  return out;
}
const put = (out, text) => { if (!text) return; if (typeof out[out.length - 1] === "string") out[out.length - 1] += text; else out.push(text); };
const ATK = { m: "Melee", r: "Ranged", w: "Weapon", s: "Spell" };
function attackWord(code, roll) { // "mw" -> "Melee Weapon Attack:", "m,r" -> "Melee or Ranged Attack Roll:"
  const kinds = code.split(",").map((c) => c.trim());
  const reach = [...new Set(kinds.map((c) => ATK[c[0]]).filter(Boolean))].join(" or ");
  const sort = ATK[(kinds[0] || "")[1]] || "";
  return `${reach}${sort ? ` ${sort}` : ""} ${roll ? "Attack Roll" : "Attack"}:`.trim();
}
// Dice the relay can roll: one kind of die with an optional fixed number, e.g. "2d6+3".
const ONE_DIE = /^\d*d\d+([+-]\d+)?$/;
function putDice(out, expr) {
  const flat = expr.replace(/\s+/g, "").replace(/−/g, "-");
  if (ONE_DIE.test(flat)) { out.push({ dice: flat }); return; }
  const terms = flat.split(/([+-])/);
  if (terms.every((t, i) => (i % 2 ? true : /^\d*d\d+$/.test(t) || /^\d+$/.test(t))) && terms.some((t) => /d/.test(t))) {
    terms.forEach((t, i) => { if (i % 2) put(out, ` ${t} `); else if (/d/.test(t)) out.push({ dice: t }); else put(out, t); });
  } else put(out, expr); // anything else (variables, multiplications) stays text
}
// Turns one text into parts: plain text, { hit: 5 } and { dice: "1d8+3" }.
function parts(text, out = []) {
  for (const piece of splitTags(String(text))) {
    if (!piece.startsWith("{@")) { put(out, piece); continue; }
    const sp = piece.indexOf(" ");
    const tag = sp < 0 ? piece.slice(2, -1) : piece.slice(2, sp);
    const seg = splitBars(sp < 0 ? "" : piece.slice(sp + 1, -1));
    switch (tag) {
      case "atk": put(out, attackWord(seg[0], false)); break;
      case "atkr": put(out, attackWord(seg[0], true)); break;
      case "hit": { const n = Number(seg[0]); if (seg[0].trim() && Number.isInteger(n)) out.push({ hit: n }); else put(out, seg[1] || seg[0]); break; }
      case "d20": { const n = Number(seg[0]); if (seg[0].trim() && Number.isInteger(n)) out.push({ dice: `1d20${n < 0 ? n : `+${n}`}` }); else put(out, seg[1] || seg[0]); break; }
      case "h": put(out, "Hit: "); break;
      case "m": put(out, "Miss: "); break;
      case "hom": put(out, "Hit or Miss: "); break;
      case "damage": case "dice": case "autodice": putDice(out, seg[0]); break;
      case "scaledice": case "scaledamage": putDice(out, seg[2] || seg[0]); break;
      case "dc": put(out, `DC ${seg[1] || seg[0]}`); break;
      case "recharge": put(out, seg[0] && seg[0] !== "6" ? `(Recharge ${seg[0]}–6)` : "(Recharge 6)"); break;
      case "actSave": put(out, `${seg[0].split(",").map((a) => ABIL_NAME[a.trim()] || titleCase(a.trim())).join(" or ")} Saving Throw:`); break;
      case "actSaveFail": put(out, `${{ 1: "First ", 2: "Second ", 3: "Third ", 4: "Fourth ", 5: "Fifth " }[seg[0]] || ""}Failure:`); break;
      case "actSaveFailBy": put(out, `Failure by ${seg[0]} or More:`); break;
      case "dcYourSpellSave": put(out, seg[0] || "your spell save DC"); break;
      case "actSaveSuccess": put(out, "Success:"); break;
      case "actSaveSuccessOrFail": put(out, "Failure or Success:"); break;
      case "actTrigger": put(out, "Trigger:"); break;
      case "actResponse": put(out, seg[0].includes("d") ? "Response—" : "Response:"); break;
      case "chance": put(out, seg[1] || `${seg[0]} percent`); break;
      case "hitYourSpellAttack": put(out, seg[0] || "your spell attack modifier"); break;
      case "quickref": parts(seg[4] || seg[0], out); break;
      case "b": case "bold": case "i": case "italic": case "s": case "strike": case "u": case "underline": case "note": case "tip":
      case "sup": case "sub": case "kbd": case "code": case "color": case "highlight": case "help": case "font":
      case "filter": case "link": case "5etools": case "book": case "adventure": case "area": case "skillCheck": case "savingThrow":
        parts(seg[0], out); break;
      default: parts(seg[2] || seg[0], out); // {@creature name|book|shown as}, {@spell name}, {@condition name} and the like
    }
  }
  return out;
}
const plain = (text) => parts(text).map((p) => (typeof p === "string" ? p : p.hit != null ? signed(p.hit) : p.dice)).join("");

// A block of entries (texts, lists, named sub-entries, tables) as one run of parts.
function entryParts(e, out = []) {
  if (e == null) return out;
  if (typeof e === "string" || typeof e === "number") return parts(String(e), out);
  if (Array.isArray(e)) { e.forEach((x, i) => { if (i) put(out, " "); entryParts(x, out); }); return out; }
  if (e.type === "list") { for (const it of e.items || []) { put(out, " • "); entryParts(it, out); } return out; }
  if (e.type === "table") {
    for (const row of e.rows || []) { put(out, " • "); (Array.isArray(row) ? row : row.row || []).forEach((c, i) => { if (i) put(out, ": "); entryParts(c.entry ?? c, out); }); }
    return out;
  }
  if (e.name) { parts(e.name, out); put(out, /[.:!?]$/.test(e.name) ? " " : ". "); }
  return entryParts(e.entries ?? e.entry ?? e.items ?? e.text, out);
}
// Names the damage type on each dice part from the words after it ("(1d4 + 2) Piercing damage").
function withDamage(list) {
  list.forEach((p, i) => {
    if (typeof p !== "object" || !p.dice) return;
    const after = typeof list[i + 1] === "string" ? /^\)?\s*([A-Za-z]+) damage/.exec(list[i + 1]) : null;
    p.dmg = after ? after[1].toLowerCase() : "";
  });
  return list;
}
function item(e) {
  if (typeof e === "string") return { name: "", parts: withDamage(parts(e)), recharge: null };
  const name = plain(e.name || "");
  const rc = /\(Recharge (\d)/.exec(name);
  return { name, parts: withDamage(entryParts(e.entries ?? e.entry ?? e.items)), recharge: rc ? Number(rc[1]) : null };
}

// ---------------------------------------------------------------- spellcasting blocks, as text
const ORD = ["Cantrips", "1st level", "2nd level", "3rd level", "4th level", "5th level", "6th level", "7th level", "8th level", "9th level"];
const USES = { daily: "/day", rest: "/rest", restLong: "/long rest", weekly: "/week", monthly: "/month", yearly: "/year", charges: " charges", recharge: "", legendary: " legendary action" };
function spellItem(sc) {
  const hidden = new Set(sc.hidden || []);
  const names = (list) => (list || []).map((s) => plain(typeof s === "string" ? s : s.entry || "")).filter(Boolean).join(", ");
  const lines = [];
  if (sc.constant && !hidden.has("constant")) lines.push(`Constant: ${names(sc.constant)}`);
  if (sc.will && !hidden.has("will")) lines.push(`At will: ${names(sc.will)}`);
  if (sc.ritual && !hidden.has("ritual")) lines.push(`Rituals: ${names(sc.ritual)}`);
  for (const [prop, unit] of Object.entries(USES)) {
    if (!sc[prop] || hidden.has(prop)) continue;
    for (const [k, list] of Object.entries(sc[prop]).sort((a, b) => parseInt(b[0], 10) - parseInt(a[0], 10))) {
      const n = parseInt(k, 10);
      lines.push(`${prop === "recharge" ? `Recharge ${n < 6 ? `${n}–6` : "6"}` : `${n}${unit}`}${k.endsWith("e") ? " each" : ""}: ${names(list)}`);
    }
  }
  if (sc.spells && !hidden.has("spells")) {
    for (const [lvl, v] of Object.entries(sc.spells)) {
      const slots = lvl === "0" ? " (at will)" : v.slots != null ? ` (${v.slots} slot${v.slots === 1 ? "" : "s"})` : "";
      lines.push(`${ORD[lvl] || `Level ${lvl}`}${slots}: ${names(v.spells)}`);
    }
  }
  const out = entryParts(sc.headerEntries || []);
  for (const l of lines) put(out, ` • ${l}`);
  if (sc.footerEntries) { put(out, " "); entryParts(sc.footerEntries, out); }
  return { name: plain(sc.name || "Spellcasting"), parts: withDamage(out), recharge: null };
}

// ---------------------------------------------------------------- "copy of that monster, with these changes"
const getPath = (o, path) => path.reduce((v, k) => (v == null ? undefined : v[k]), o);
function setPath(o, path, value) { let t = o; path.slice(0, -1).forEach((k) => { t = t[k] ??= {}; }); t[path[path.length - 1]] = value; }
function walk(x, fn) { // every text inside, however deep
  if (typeof x === "string") return fn(x);
  if (Array.isArray(x)) return x.map((y) => walk(y, fn));
  if (x && typeof x === "object") { const o = {}; for (const [k, v] of Object.entries(x)) o[k] = walk(v, fn); return o; }
  return x;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const arr = (x) => (Array.isArray(x) ? x : [x]);
const byText = (a, b) => String(a).toLowerCase().localeCompare(String(b).toLowerCase());

function fillVariables(obj, m) { // <$name$>, <$to_hit__str$> and the like inside a change
  return walk(obj, (s) => s.replace(/<\$([^$]+)\$>/g, (all, v) => {
    const [mode, detail] = v.split("__");
    const sizeMult = { L: 2, H: 3, G: 4 }[(m.size || ["M"])[0]] ?? 1;
    switch (mode) {
      case "name": return m.name;
      case "short_name": return shortName(m);
      case "title_short_name": return shortName(m, true);
      case "dc": case "spell_dc": return 8 + mod(m[detail]) + profBonus(m.cr);
      case "to_hit": return signed(profBonus(m.cr) + mod(m[detail]));
      case "damage_mod": { const t = mod(m[detail]); return t === 0 ? "" : t > 0 ? ` + ${t}` : ` - ${Math.abs(t)}`; }
      case "damage_avg": return Math.floor(sum(detail.replace(/\b(str|dex|con|int|wis|cha)\b/gi, (a) => mod(m[a.toLowerCase()])).replace(/\bsize_mult\b/g, sizeMult)));
      case "size_mult": return detail ? Math.floor(sum(`${sizeMult} * ${detail}`)) : sizeMult;
      default: return all;
    }
  }));
}
function replaceText(m, path, c, namesOnly) {
  const ents = getPath(m, path); if (!ents) return;
  const re = new RegExp(c.replace, `g${c.flags || ""}`);
  const swap = (s) => (c.tagInsensitive ? s.replace(re, c.with) : splitTags(s).map((p) => (p.startsWith("{@") ? p : p.replace(re, c.with))).join(""));
  if (namesOnly) { ents.forEach((e) => { if (e.name) e.name = walk(e.name, swap); }); return; }
  const props = c.props || [null, "entries", "headerEntries", "footerEntries"];
  if (props.includes(null)) setPath(m, path, ents.map((e) => (typeof e === "string" ? walk(e, swap) : e)));
  getPath(m, path).forEach((e) => props.forEach((p) => { if (p != null && e && e[p]) e[p] = walk(e[p], swap); }));
}
function replaceInList(m, path, c, mustFind) {
  const list = getPath(m, path);
  if (!list) { if (mustFind) throw new Error(`no "${path.join(".")}" to change`); return false; }
  let ix;
  if (c.replace && c.replace.regex) { const re = new RegExp(c.replace.regex, c.replace.flags || ""); ix = list.findIndex((e) => (e.name ? re.test(e.name) : typeof e === "string" ? re.test(e) : false)); }
  else if (c.replace && c.replace.index != null) ix = c.replace.index;
  else ix = list.findIndex((e) => (e.name ? e.name === c.replace : e === c.replace));
  if (ix >= 0) { list.splice(ix, 1, ...arr(c.items)); return true; }
  if (mustFind) throw new Error(`no "${c.replace}" in "${path.join(".")}" to replace`);
  return false;
}
function addBonus(m, field, wanted, abilOf) { // proficiency (1) or expertise (2) in saves or skills
  m[field] = m[field] || {};
  for (const [k, level] of Object.entries(wanted)) {
    const total = level * profBonus(m.cr) + mod(m[abilOf(k)]);
    if (!m[field][k] || Number(m[field][k]) < total) m[field][k] = signed(total);
  }
}
const USE_PROPS = ["recharge", "legendary", "charges", "rest", "restLong", "daily", "weekly", "monthly", "yearly"];
function changeSpells(m, c) {
  if (!m.spellcasting) throw new Error("no spellcasting to change");
  const sc = c.mode === "addSpells" && c.name ? m.spellcasting.find((e) => e.name === c.name) : m.spellcasting[0];
  if (!sc) throw new Error(`no spellcasting called "${c.name}"`);
  const swapIn = (holder, k, r) => {
    const ix = holder[k].indexOf(r.replace);
    if (ix < 0) throw new Error(`no spell "${r.replace}" to replace`);
    holder[k].splice(ix, 1, ...arr(r.with)); holder[k].sort(byText);
  };
  if (c.mode === "addSpells") {
    for (const [k, nu] of Object.entries(c.spells || {})) {
      sc.spells = sc.spells || {};
      if (!sc.spells[k]) { sc.spells[k] = nu; continue; }
      for (const [kk, v] of Object.entries(nu)) {
        const old = sc.spells[k];
        if (!old[kk]) old[kk] = v; else if (Array.isArray(old[kk])) old[kk] = old[kk].concat(v).sort(byText); else if (typeof old[kk] !== "object") old[kk] = v;
      }
    }
    for (const p of ["constant", "will", "ritual"]) if (c[p]) (sc[p] = sc[p] || []).push(...c[p]);
    for (const p of USE_PROPS) if (c[p]) for (const [k, list] of Object.entries(c[p])) { sc[p] = sc[p] || {}; (sc[p][k] = sc[p][k] || []).push(...list); }
  } else if (c.mode === "replaceSpells") {
    for (const [k, reps] of Object.entries(c.spells || {})) if (sc.spells && sc.spells[k]) reps.forEach((r) => swapIn(sc.spells[k], "spells", r));
    if (c.daily) for (const [k, reps] of Object.entries(c.daily)) reps.forEach((r) => swapIn(sc.daily, k, r));
  } else {
    for (const [k, gone] of Object.entries(c.spells || {})) if (sc.spells && sc.spells[k] && sc.spells[k].spells) sc.spells[k].spells = sc.spells[k].spells.filter((s) => !gone.includes(s));
    for (const p of USE_PROPS) if (c[p]) for (const [k, gone] of Object.entries(c[p])) { sc[p] = sc[p] || {}; sc[p][k] = (sc[p][k] || []).filter((s) => !gone.includes(s)); }
  }
}
function change(m, prop, c) {
  const path = prop ? prop.split(".") : null;
  if (typeof c === "string") {
    if (c !== "remove") throw new Error(`unknown change "${c}"`);
    if (path) { const holder = getPath(m, path.slice(0, -1)); if (holder) delete holder[path[path.length - 1]]; }
    return;
  }
  const at = () => getPath(m, path);
  const own = () => { const p = c.prop ? c.prop.split(".") : []; if (path && !same(path, ["*"])) p.unshift(...path); return p; };
  switch (c.mode) {
    case "appendStr": setPath(m, path, at() ? `${at()}${c.joiner || ""}${c.str}` : c.str); break;
    case "replaceName": replaceText(m, path, c, true); break;
    case "replaceTxt": replaceText(m, path, c, false); break;
    case "prependArr": setPath(m, path, at() ? arr(c.items).concat(at()) : arr(c.items)); break;
    case "appendArr": setPath(m, path, at() ? at().concat(arr(c.items)) : arr(c.items)); break;
    case "appendIfNotExistsArr": setPath(m, path, at() ? at().concat(arr(c.items).filter((it) => !at().some((x) => same(it, x)))) : arr(c.items)); break;
    case "replaceArr": replaceInList(m, path, c, true); break;
    case "replaceOrAppendArr": if (!replaceInList(m, path, c, false)) setPath(m, path, at() ? at().concat(arr(c.items)) : arr(c.items)); break;
    case "insertArr": { if (!at()) throw new Error(`no "${path.join(".")}" to insert into`); at().splice(c.index >= 0 ? c.index : at().length, 0, ...arr(c.items)); break; }
    case "removeArr": {
      const list = at();
      if (c.names) arr(c.names).forEach((n) => { const ix = list.findIndex((e) => e.name === n); if (ix >= 0) list.splice(ix, 1); else if (!c.force) throw new Error(`no "${n}" in "${path.join(".")}" to remove`); });
      else if (c.items) arr(c.items).forEach((it) => { const ix = list.findIndex((e) => e === it); if (ix >= 0) list.splice(ix, 1); else throw new Error(`no "${it}" in "${path.join(".")}" to remove`); });
      else throw new Error("removal without names or items");
      break;
    }
    case "renameArr": { const list = at(); if (!list) throw new Error(`no "${path.join(".")}" to rename in`); arr(c.renames).forEach((r) => { const e = list.find((x) => x && x.name === r.rename); if (!e) throw new Error(`no "${r.rename}" to rename`); e.name = r.with; }); break; }
    case "calculateProp": { let t = getPath(m, path); if (!t) { t = {}; setPath(m, path, t); } t[c.prop] = sum(c.formula.replace(/<\$([^$]+)\$>/g, (a, v) => (v === "prof_bonus" ? profBonus(m.cr) : v === "dex_mod" ? mod(m.dex) : NaN))); break; }
    case "scalarAddProp": case "scalarMultProp": {
      const t = at(); if (!t) break;
      const one = (k) => { let v = c.mode === "scalarAddProp" ? Number(t[k]) + c.scalar : Number(t[k]) * c.scalar; if (c.mode === "scalarMultProp" && c.floor) v = Math.floor(v); t[k] = typeof t[k] === "string" ? signed(v) : v; };
      if (c.prop === "*") Object.keys(t).forEach(one); else one(c.prop);
      break;
    }
    case "setProp": setPath(m, own(), clone(c.value)); break;
    case "prefixSuffixStringProp": { const s = getPath(m, own()); if (typeof s === "string") setPath(m, own(), `${c.prefix || ""}${s}${c.suffix || ""}`); break; }
    case "addSenses": {
      m.senses = m.senses || [];
      arr(c.senses).forEach((s) => {
        const ix = m.senses.findIndex((x) => new RegExp(`${s.type} (\\d+)`, "i").test(x));
        if (ix < 0) m.senses.push(`${s.type} ${s.range} ft.`);
        else if (Number(new RegExp(`${s.type} (\\d+)`, "i").exec(m.senses[ix])[1]) < s.range) m.senses[ix] = `${s.type} ${s.range} ft.`;
      });
      break;
    }
    case "addSaves": addBonus(m, "save", c.saves, (k) => k); break;
    case "addSkills": addBonus(m, "skill", c.skills, (k) => SKILL_ABIL[k]); break;
    case "addAllSaves": addBonus(m, "save", Object.fromEntries(ABILS.map((a) => [a, c.saves])), (k) => k); break;
    case "addAllSkills": addBonus(m, "skill", Object.fromEntries(Object.keys(SKILL_ABIL).map((s) => [s, c.skills])), (k) => SKILL_ABIL[k]); break;
    case "addSpells": case "replaceSpells": case "removeSpells": changeSpells(m, c); break;
    case "maxSize": { const max = SIZE_ORDER.indexOf(c.max); const cur = (m.size || []).map((s) => SIZE_ORDER.indexOf(s)).sort((a, b) => a - b); const keep = cur.filter((i) => i <= max); m.size = (keep.length ? keep : [max]).map((i) => SIZE_ORDER[i]); break; }
    case "scalarMultXp": break; // experience points are not part of a stat block here
    case "scalarAddHit": { const v = at(); if (v) setPath(m, path, walk(v, (s) => s.replace(/{@hit ([-+]?\d+)}/g, (a, n) => `{@hit ${Number(n) + c.scalar}}`))); break; }
    case "scalarAddDc": { const v = at(); if (v) setPath(m, path, walk(v, (s) => s.replace(/{@dc (\d+)(?:\|[^}]+)?}/g, (a, n) => `{@dc ${Number(n) + c.scalar}}`))); break; }
    default: throw new Error(`unknown change "${c.mode}"`);
  }
}
function applyCopy(from, to, notInherited = NOT_INHERITED_MONSTER) {
  const meta = to._copy;
  const mods = {};
  const addMods = (src) => { for (const [k, v] of Object.entries(src || {})) mods[k] = (mods[k] || []).concat(clone(arr(v))); };
  addMods(meta._mod);
  const templates = (meta._templates || []).map((t) => {
    const found = TEMPLATES.find((x) => x.name.toLowerCase().trim() === t.name.toLowerCase().trim() && x.source.toLowerCase().trim() === t.source.toLowerCase().trim());
    if (!found) throw new Error(`template "${t.name}" (${t.source}) is not in this source`);
    return clone(templateResolved(found));
  });
  templates.forEach((t) => addMods(t.apply && t.apply._mod));
  const ownKeys = new Set(Object.keys(to));
  for (const k of Object.keys(from)) {
    if (to[k] === null) { delete to[k]; continue; }
    if (to[k] == null && (!notInherited.has(k) || (meta._preserve && (meta._preserve["*"] || meta._preserve[k])))) to[k] = from[k];
  }
  templates.forEach((t) => { for (const [k, v] of Object.entries((t.apply && t.apply._root) || {})) if (!ownKeys.has(k)) to[k] = v; });
  for (const k of Object.keys(mods)) mods[k] = fillVariables(mods[k], to);
  const rank = (p) => ["_", "*"].indexOf(p);
  for (const [prop, list] of Object.entries(mods).sort((a, b) => rank(a[0]) - rank(b[0]))) {
    for (const p of prop === "*" ? ENTRY_PROPS : [prop === "_" ? null : prop]) for (const c of list) change(to, p, c);
  }
  delete to._copy;
}
function templateResolved(t, chain = []) { // a template can itself be a copy of another template
  if (!t._copy) return t;
  if (chain.includes(t)) throw new Error(`template "${t.name}" is a copy of itself`);
  const want = key(t._copy);
  const parent = TEMPLATES.find((x) => x !== t && key(x) === want);
  if (!parent) throw new Error(`template "${t.name}" is a copy of "${t._copy.name}", which is not in this source`);
  applyCopy(clone(templateResolved(parent, [...chain, t])), t, NOT_INHERITED);
  return t;
}
function resolved(id, chain = []) {
  if (DONE.has(id)) return DONE.get(id);
  const raw = RAW.get(id);
  if (!raw) throw new Error("this monster is not in the source");
  const m = clone(raw);
  if (m._copy) {
    if (chain.includes(id)) throw new Error("the monster is a copy of itself");
    const parent = key(m._copy);
    if (!RAW.has(parent)) throw new Error(`it is a copy of "${m._copy.name}" (${m._copy.source}), which is not in this source`);
    applyCopy(clone(resolved(parent, [...chain, id])), m);
  }
  DONE.set(id, m);
  return m;
}

// ---------------------------------------------------------------- the common stat block
const crText = (cr) => (cr == null ? "" : String(cr.cr ?? cr));
const acOf = (m) => { const a = (m.ac || [])[0]; return typeof a === "number" ? a : a && typeof a.ac === "number" ? a.ac : null; };
function acNote(m) {
  return (m.ac || []).map((a, i) => {
    if (typeof a === "number") return i ? String(a) : "";
    if (a.special) return plain(a.special);
    const from = (a.from || []).map(plain).join(", ");
    return [i ? String(a.ac) : "", from, a.condition ? plain(a.condition) : ""].filter(Boolean).join(" ");
  }).filter(Boolean).join("; ");
}
function speedText(m) {
  const s = m.speed;
  if (s == null) return "";
  if (typeof s === "number") return `${s} ft`;
  const out = [];
  for (const k of ["walk", "burrow", "climb", "fly", "swim"]) {
    const v = s[k]; if (v == null) continue;
    const n = v === true ? (typeof s.walk === "number" ? s.walk : s.walk && s.walk.number) : typeof v === "number" ? v : v.number;
    out.push(`${k === "walk" ? "" : `${k} `}${n} ft${v && v.condition ? ` ${plain(v.condition)}` : ""}`);
  }
  if (s.choose) out.push(`${(s.choose.from || []).join(" or ")} ${s.choose.amount} ft${s.choose.note ? ` ${s.choose.note}` : ""}`);
  return out.join(", ");
}
function initOf(m) {
  const i = m.initiative;
  if (i == null) return typeof m.dex === "number" ? mod(m.dex) : null;
  if (typeof i === "number") return i;
  if (typeof i !== "object") return null;
  if (typeof i.initiative === "number") return i.initiative;
  if (typeof m.dex !== "number") return null;
  return mod(m.dex) + (i.proficiency && crNumber(m.cr) < 101 ? i.proficiency * profBonus(m.cr) : 0);
}
function sheet(m) {
  const abilities = ABILS.map((a) => {
    const score = typeof m[a] === "number" ? m[a] : 10;
    const save = m.save && m.save[a] != null ? parseInt(m.save[a], 10) : NaN;
    return { key: a.toUpperCase(), score, mod: mod(score), save: Number.isFinite(save) ? save : mod(score), prof: Number.isFinite(save) };
  });
  const skills = Object.entries(m.skill || {}).filter(([, v]) => typeof v === "string" || typeof v === "number")
    .map(([k, v]) => ({ name: titleCase(k), bonus: parseInt(v, 10) })).filter((s) => Number.isFinite(s.bonus));
  const casting = (m.spellcasting || []).map((sc) => ({ where: sc.displayAs || "trait", item: spellItem(sc) }));
  const group = (title, prop) => ({ title, items: [...casting.filter((c) => c.where === prop).map((c) => c.item), ...(m[prop] || []).map(item)] });
  const pp = m.passive != null && Number.isFinite(Number(m.passive)) ? Number(m.passive) : typeof m.wis === "number" ? 10 + mod(m.wis) : null;
  return {
    name: m.name, book: m.source, cr: crText(m.cr), pb: profBonus(m.cr),
    ac: acOf(m), acNote: acNote(m), hp: m.hp && typeof m.hp.average === "number" ? m.hp.average : null,
    hd: m.hp ? (m.hp.formula || (m.hp.special != null ? plain(String(m.hp.special)) : "")) : "",
    speed: speedText(m), init: initOf(m), pp, senses: (m.senses || []).map(plain).join(", "),
    abilities, skills,
    groups: [group("Traits", "trait"), group("Actions", "action"), group("Bonus actions", "bonus"), group("Reactions", "reaction"),
      group("Legendary actions", "legendary"), group("Mythic actions", "mythic")].filter((g) => g.items.length),
  };
}

export default {
  id: "5etools",
  name: "5e.tools format",
  hint: "Address of a 5e.tools data folder (the one holding index.json), or of a single monster file",
  async load(files) {
    RAW = new Map(); DONE = new Map(); TEMPLATES = [];
    let sets;
    if (/\.json$/i.test(files.address)) sets = [await files.json("")];
    else {
      const index = await files.json("index.json");
      sets = await Promise.all(Object.values(index).map((f) => files.json(f)));
      try { TEMPLATES = (await files.json("template.json")).monsterTemplate || []; } catch { TEMPLATES = []; }
    }
    for (const set of sets) for (const m of (set && set.monster) || []) if (m && m.name && m.source) RAW.set(key(m), m);
    const list = [];
    for (const [id, raw] of RAW) {
      try { const m = resolved(id); list.push({ id, name: m.name, book: m.source, cr: crText(m.cr), hp: m.hp && typeof m.hp.average === "number" ? m.hp.average : null, ac: acOf(m), init: initOf(m) }); }
      catch (e) { list.push({ id, name: raw.name, book: raw.source, error: e.message }); }
    }
    return list;
  },
  async get(id) { return sheet(resolved(id)); },
  // For checks only: the monster with its copy resolved, still in the 5e.tools format.
  _resolved: (id) => resolved(id),
};
