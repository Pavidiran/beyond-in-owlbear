# Beyond in Owlbear — plan (draft, 2026-11-07)

## Goal
Use the real D&D Beyond character sheets inside Owlbear Rodeo, so future campaigns with
player-built characters do not need hand-transcribed sheets. The Stormwreck extension stays
as it is for the current campaign.

## What we verified on 2026-10-22
- A D&D Beyond character page loads inside a cross-origin iframe (no frame-ancestors header).
- The sign-in page refuses to load in a frame, so login must happen in a pop-up window.
- An Owlbear extension cannot call D&D Beyond's API with the player's session (origin check).
- Rolls made inside D&D Beyond only leave it through the unofficial "game log" websocket,
  which needs a server holding the DM's session cookie (ToS grey area).
- Firefox/Safari isolate third-party cookies: the framed sheet may stay logged out there.

## Revision 2026-11-08 (after testing v0.1 in a room)
The framed D&D Beyond page is too big and shows everything; a compact panel like the Stormwreck
one is wanted, and characters should come from the campaign, not from pasted links. Both need
character data, and only the DM's login can read the campaign, so the relay becomes the data
source for everything. D&D Beyond stays the source of truth; Owlbear shows a compact view of it.

Data flow:
1. **Relay** (Python, runs on the DM's PC during sessions, DM cookie + campaign id):
   reads the campaign roster, pulls each character's full data (refreshes every ~15 s and when
   a game-log event arrives), reduces it to a compact sheet (~2 KB), listens to the game log for
   rolls, and later applies HP/slot changes back to D&D Beyond.
2. **DM background page** (manifest `background_url`, runs whenever the DM's Owlbear tab is open):
   connects to the relay on localhost, keeps the compact sheets, writes a tiny per-character
   summary (name, HP, AC, initiative, level) plus battle and roll log into room metadata (16 KB
   cap), and broadcasts full sheets to players on change and on request.
3. **Panel** (everyone, action popover): compact sheet like the Stormwreck one: vitals, saves,
   skills, attacks, features, spells, battle tracker, roll log. Rolls go through Dice+ (with the
   internal fallback) exactly as before. HP changes are sent to the DM page → relay → D&D Beyond.
   Rolls players make inside D&D Beyond also appear (via the game log); initiative rolls, from
   either side, put the character in the battle tracker.
   "Open full sheet" keeps the v0.1 framed window for inventory, backstory etc.

Consequences: players need nothing installed; fresh data only flows while the DM's Owlbear tab
and the relay are running (players keep the last copy they saw, marked with its age).

## Architecture (v0.1, superseded above)
Separate static extension, own repo + GitHub Pages, deployed with git like the other one.

1. **Popover (roster)** — per-room list of characters stored in room metadata.
   DM pastes D&D Beyond links and a display name. Anyone clicks "Open sheet".
2. **Sheet window (Owlbear modal)** — our page with a toolbar (Sign in, Reload, New tab, Close)
   and the D&D Beyond sheet in an iframe underneath. Sign in opens the pop-up; when it closes
   the sheet reloads logged in.
3. **Later, optional: battle tracker** ported from Stormwreck sheets (initiative, hidden enemy
   HP, turn order). D&D Beyond has no shared initiative inside Owlbear. Initiative would be typed
   or rolled with Dice+, since we cannot read rolls from the sheet.
4. **Roll relay (DM only, no player setup).** Players roll normally in their D&D Beyond sheet
   (attacks, checks, saves, damage, initiative). Every roll goes into the campaign's game log.
   A small program the DM runs during the session subscribes to that game log with the DM's
   D&D Beyond session cookie and campaign ID, and pushes each roll to the DM's Owlbear panel over
   a local websocket (localhost). The panel writes it into the room's shared roll log and shows
   a pop-up, so everyone sees "Arthur: Battleaxe attack 17 (1d20+5)". Initiative rolls can fill
   the battle tracker automatically.
   - Prior art proving the game-log part: AstralBridge (Python, for Foundry) and beyond-mcp.
   - DM setup, once: install the relay, paste the CobaltSession cookie value and campaign ID.
     Players install nothing.
   - Unofficial API, ToS grey area, can break when D&D Beyond changes things. Only the DM's
     cookie is involved and it never leaves the DM's machine.
   - Owl20 (Beyond20 + Owlbear bridge) exists but needs browser extensions on every player's
     machine, which is what we want to avoid.
   - Dice+ stays useful for GM/enemy rolls inside Owlbear; it cannot read D&D Beyond rolls.

## Milestones
- M1: roster + sheet window. Test in a real room: public sheet renders, pop-up login works from
  inside Owlbear, edits persist after reload.
- M2: roll relay. Relay program + "Relay" status in the DM's panel + shared roll log in the room.
  Test: player rolls in D&D Beyond, everyone sees it in Owlbear within a second or two.
- M3: battle tracker port, fed by relayed initiative rolls.

## Risks
- D&D Beyond can add a frame-ancestors header any day; the extension would stop working overnight.
- Pop-ups might be blocked inside Owlbear's extension iframe. Fallback: "New tab" button.
- Sheets must be set to Public in D&D Beyond to be viewable before login.

## Decisions to make
- [ ] Repo: public `Pavidiran/beyond-in-owlbear` (public is required for free GitHub Pages).
- [ ] Relay runtime: Python script (DM installs Python once, same as AstralBridge) or a single
      .exe built from it. Suggest: Python first, .exe later if it proves itself.
- [ ] Cookie handling: DM pastes the CobaltSession cookie into a local config file (expires every
      few weeks, re-paste), or the relay opens a login window and grabs it itself (more code).
- [ ] What a relayed roll looks like in Owlbear: text in the shared roll log + pop-up. (3D dice
      cannot replay a given result.)
- [ ] Access: everyone can open every sheet (simple) vs. each player claims one.
- [ ] Sheet window: large modal (1280×900) or full screen?

## Outcome 2026-11-08 — v0.2.0 is the direction
The "translation layer" idea (relay + own compact panel) was rejected by the user: D&D Beyond
should handle everything, we only distort the page. v0.2.0 shows dndbeyond.com in the action
popover (440 wide → D&D Beyond's mobile layout), scaled, with the site header cropped, pop-up
sign-in, campaign home, character picker, panel size presets. User tested in a room: works,
including sign-in and the campaign page inside the panel.
Open ideas, only if asked: DM-only game-log relay for shared rolls; battle tracker port.

## Finding 2026-11-08 — Firefox/Safari sign-in
Framed D&D Beyond stays logged out in Firefox/Safari. Mozilla's opener heuristic only fires when the
framed site itself opens the pop-up; D&D Beyond never does, and only its own code could call the
Storage Access API. No code-side fix exists. Firefox/Safari players: one-time shield/cross-site
cookie exception for owlbear.rodeo. Chrome/Edge: nothing. The panel shows this per browser (v0.2.4).

## v0.4.0 (2026-11-08): roll log + battle tracker, and the localhost problem
- Panel gains a drawer: relay status dot, Rolls tab (shared log, last 25), Battle tab (initiative
  order, hidden enemy HP for the DM, Next/Back with turn pop-ups for everyone). All writes re-read
  the room first. Background page (manifest background_url) on the DM's side connects to Beyond
  Relay on ws://localhost:8790 and writes relayed rolls into the room; "Initiative" rolls enter the
  battle tracker keyed by D&D Beyond character id. Rooms whose campaign link differs ignore rolls.
- Real roll format confirmed (data.action "Initiative"/"Greatsword"/"dex", rolls[].rollType
  "roll"/"to hit"/"check", result.total/text, set[].dice[].dieValue).
- BLOCKER found: browsers now gate connections from internet pages to localhost ("Local Network
  Access"). Chrome 147+ blocks it inside iframes unless the parent (Owlbear) delegates the
  permission, which Owlbear does not; verified denied in Chromium 152. Firefox 154+ shows a
  permission prompt. => The localhost hop needs replacing by an internet hop (hosted hub both the
  relay and the extension connect out to). Decision pending with the user.

## v0.4.1 / relay 0.4.0 (2026-11-08): public address through a Cloudflare quick tunnel
User rejected hosted servers and third-party mailboxes; wants one small app, no accounts. Chosen:
the relay opens a Cloudflare quick tunnel (cloudflared, free, no account/domain, random
*.trycloudflare.com address per run). Relay code = "<subdomain>/<per-run secret>"; DM pastes it into
the panel settings (room metadata config.relayCode); the DM's background page connects to
wss://<subdomain>.trycloudflare.com/?k=<secret>. Relay rejects wrong secrets (close 4001).
Funding (asked by the user): Cloudflare's free tier is a deliberate business strategy — free traffic
strengthens ISP peering and threat intelligence, uses spare capacity, and feeds paid conversions.
Note: Claude was not allowed to open a tunnel itself; first real tunnel test is the user's.

## v0.5.0 / relay 0.5.0 (2026-11-08): party hit points
Read-only HP for every campaign character (roster: /api/campaign/stt/active-short-characters/{id},
character: character-service v5, DM bearer token). Max HP = override, else base + bonus + CON mod x level
+ "hit-points-per-level" x level + flat "hit-points" bonuses without dice (dice ones are potions).
Verified against a public sheet (37/45) and the user's campaign (2 characters). Polled every 20 s,
sent on change, stored in room metadata (KEYS.party), shown at the top of the Battle tab and on PC rows.
Note: dndbeyond-mcp's calculateMaxHp (base + bonus) is wrong — it ignores CON.

## v0.6.0 / relay 0.6.0 (2026-11-08): DM edits player HP, written back to D&D Beyond
Verified with the user's OK: the DM's session may write HP to a character owned by another account
(PUT character-service /character/v5/life/hp/damage-taken, body {characterId, removedHitPoints,
temporaryHitPoints} — temporaryHitPoints is required). Panel (DM) → LOCAL broadcast → bg → relay ws
{type:"hp"} → relay re-reads, applies 5e rules (temp HP soaks damage, clamp 0..max), writes, re-reads,
pushes party update. Only characters of the campaign are accepted.

## Finding 2026-11-08: open D&D Beyond sheets cannot be live-updated
Checked the character-app bundle (media.dndbeyond.com/character-app, main.*.js): the sheet loads the
character once on mount (characterLoadRequest guarded by a one-shot state), has no focus/interval
refetch, and its message broker only handles "character-sheet/item-shared/fulfilled" (re-requests the
party inventory). Game-log types present: dice/roll/{pending,fulfilled,rejected}, dice/set/update,
map/activate/fulfilled. => No signal makes an open sheet re-read HP; only a reload does. The panel
auto-reloads sheets it opened itself (party-list names); "My characters" flow needs ↻ + pick.

## v0.6.5 (2026-11-08): character list instead of "My characters"
Why: a sheet reached through D&D Beyond's own links is invisible to the panel (cross-origin), so it can't be
reloaded after a DM HP edit, and a player acting on stale HP can overwrite the DM's change. ↻ now shows the
campaign's characters (relay roster); the panel opens the picked sheet itself, remembers it, and reloads it
after any DM edit to that character, even if the player clicked elsewhere inside D&D Beyond (user's call).
Players may open any listed sheet; editing still needs the owner's D&D Beyond login.

## Research 2026-11-08: how D&D Beyond's own map tool (Maps, /games/{campaignId}) gets character HP
- Batch summary endpoint: POST https://character-service-scds.dndbeyond.com/v2/characters, Bearer token,
  body {"characterIds":[...]} -> {foundCharacters, notFoundIds, queuedIds}. Each character has
  hitPointInfo {current, maximum, temp, removedHp, baseTotalHp, override} computed by DDB, plus
  conditions, deathSaveInfo, armorClass, initiativeBonus/Score. One request for the whole party, ~11 KB
  for 2 characters (vs ~260 KB per character from character/v5). Verified with the DM session.
- Maps embeds the sheet and bridges window messages between the sheet frame and the game log. On a
  "character-sheet/character-update/fulfilled" message for the shown character it reloads the embedded
  sheet, but only when that sheet does not have focus. Those messages never reached our relay's game-log
  feed (tested), so they seem to originate from sheets running inside Maps; not available to us.
- Cheap change marker also exists: character/v5/characters/list?userId=X (~660 B gzip, any campaign
  member readable with the DM session) has lastModifiedDate == character dateModified, which moves on
  every HP change (DM write, temp HP, sheet edit; verified to the second).

## Next session (noted 2026-11-08, end of day)
State: extension v0.7.0 and relay 0.9.0 live and working (user confirmed fast HP sync).
1. Monster quick-load ("grimoire"): load a monster's stats (HP, AC, initiative bonus, maybe attacks)
   into the battle tracker in one step instead of typing them. Check existing options first
   (e.g. D&D Beyond's monster service via the relay, or an existing Owlbear extension).
2. Monster tab: roll monster attacks, saves and damage from the panel.
3. Logos and relay window: nicer logos for the extension (Owlbear toolbar icon) and the relay
   (program icon), and make the relay window nicer to look at with fewer buttons (ask which;
   candidates: "Paste cookie instead...", the separate "Save & connect").
4. Music per map: check existing Owlbear extensions first; otherwise a separate extension.
Known open issue: a player acting in a stale sheet can overwrite a DM HP edit (mitigated by
auto-reload of sheets opened from the character list).

## Monsters: research and decisions (2026-11-09)
Source: GET https://monster-service.dndbeyond.com/v1/Monster?search=<q>&skip=0&take=<n>[&sources=<id>]
(no login needed; no CORS, so it goes through the relay). accessType per id: 1 = free with full stats,
4 = no access (search shows the name, HP/AC come back as 0). Basic rules: sources 1 (2014, 334) and 147
(2024, 510) -> 668 free monsters. Lookups from https://www.dndbeyond.com/api/config/json:
challengeRatings (id -> proficiencyBonus), abilitySkills (id -> name, stat).

Parsing measured over all 668 free monsters (both 2014 and 2024 wording):
- attack bonus 960/960; every dice expression extractable; damage incl. type fully parsed in 1133/1168
  entries (misses: riders, healing, "lightning or thunder"); saves 436 entries.
- structured fields: ability scores 668/668, hit dice 668/668, save proficiencies (bonus = mod + PB of CR,
  plus bonusModifier if set), skills with final value, initiativeBonus 329 (else Dex mod), recharge 154.
- Multiattack is free prose (simple pattern resolves only 152/322) -> NOT automated: show the sentence as a
  note above the attack buttons; dice inside it (e.g. Violet Fungus "1d4 Rotting Touch attacks") clickable.

Decisions (user):
- Quick-load in the Battle tab's add row: search via the relay, picking fills name/HP/AC/initiative bonus;
  locked monsters shown marked, values then typed by hand. HP = D&D Beyond's fixed average (no rolling, no toggle).
- Monster sheet with roll buttons: checks, saves, skills, initiative, HP, attacks, damage, recharge.
- Monster rolls VISIBLE TO EVERYONE by default, with a toggle in the room settings (gear) to hide them.

## Monster rolls into D&D Beyond's game log: VERIFIED (2026-11-12)
D&D Beyond's own map tool rolls monster dice client-side and dispatches a "dice/roll/fulfilled" message with
context {entityId: <monster id>, entityType: "monster", name, messageScope, messageTarget}. Scope "gameId" =
everyone, scope "userId" + messageTarget = DM user id = hidden (DM only).
Test: the relay's game-log websocket sent one hidden Goblin "Scimitar" roll (8); no echo on the socket, but
game-log-rest-live.../v1/getmessages shows it stored at the top of the history (scope userId).
Plan: click in our monster sheet -> Dice+ rolls (3D dice in Owlbear) -> its result is posted by the relay as
a monster roll (public or hidden per the room toggle) -> appears in D&D Beyond's game log and comes back into
our roll log/Battle tab like player rolls (dedupe by rollId).

## Monster rolls with D&D Beyond's 3D dice: VERIFIED (2026-11-12)
Sheets animate incoming rolls when: eventType "dice/roll/deferred", viewer's dice visibility "shared" (or
"self" and own userId), dice renderer ready, tab visible, roll newer than page load. Relay sent a public
Goblin roll as deferred (persist false) then fulfilled: the user saw the 3D dice in their open sheet.
Side effect: the roll was filed twice (same rollId): once by the relay, once by the user's open sheet, which
files a deferred roll carrying its own userId after the dice land (the relay posts with the DM's userId).
Verified again with a unique label ("Scimitar 1"): stored twice (relay + DM's open sheet), same rollId;
D&D Beyond's log display shows it once (merges by rollId).
DECISION (user): the game log is the truth for rolls; the relay is our only reader/writer of it (HP travels
via character data instead). Relay always sends "deferred" + "fulfilled"; a roll's identity is its rollId,
every reader dedupes by it (relay already does). No waiting/timing logic.
Dice+ no longer needed for monster rolls (optional extra only).

## Monsters built: extension 0.8.0, relay 0.10.0 (2026-11-13)
- Relay: monster-search / monster-get / monster-roll requests (reply {type:"reply", reqId, ok, ...}).
  Search = monster-service ?search (no login; the DM's session unlocked nothing extra in a test), free
  results first, exact/prefix match first, 20 shown. Stat block built from D&D Beyond data: saves = mod +
  PB(CR) + bonusModifier (matches printed blocks), skills parsed from skillsHtml (417/417), initiative =
  initiativeBonus else Dex mod, entry text split into text + attack buttons + dice buttons (damage type
  from "... (XdY + Z) <type> damage"), recharge from "(Recharge N-6)".
- Roll types used: only those seen in real rolls (to hit, damage, check, save, roll); checks/saves use
  the lowercase ability as action like D&D Beyond ("dex"). Relay rolls the dice (secrets), sends
  deferred, then fulfilled 4 s later (verified spacing); first copy seen (relay's or the DM sheet's,
  same values) is forwarded, the rest dropped by rollId. Verified 2026-11-13: hidden Goblin roll stored
  in getmessages with scope userId.
- Hidden rolls (scope userId, also players' "to DM" rolls) never enter the room: the DM's background
  page keeps them in localStorage "bio-hidden-log"; the DM's Rolls tab merges them, marked "hidden".
- Panel opens its own websocket to the relay (DM only, on first monster action) for requests; stat
  blocks stay in panel memory, battle rows store only monsterId. Monster initiative rolls set the row
  with the same name ("Goblin 2").
- Adding rows still rolls a quick local initiative (and Re-roll enemies); the sheet's Initiative
  button rolls through D&D Beyond.
- Advantage/disadvantage: not built. Decision (user): the DM simply rolls twice.

## Chrome/Edge can't be signed in inside the panel; relay-served sheets tested (2026-11-13)
PROBLEM (reproduced in Chrome 157 and Edge 157 with a local two-site test): D&D Beyond's login cookie
(CobaltSession) has no SameSite attribute; Chromium treats that as Lax and never sends it to a page
embedded in another site. So the framed sheet is always logged out in every Chromium browser, whatever
the settings (Storage Access only covers SameSite=None cookies; the Edge override policy is obsolete since
132). Firefox does not apply Lax-by-default, which is why the framed sheet works there. The README's
"Chrome and Edge need nothing" was never tested and is wrong.
REJECTED by the user: opening the sheet in its own window on Chromium (design change, not wanted).

IDEA (user likes it): players never log in; the panel frames the RELAY's address and the relay fetches
the sheet with the DM's login. FEASIBILITY TEST with a throwaway local proxy (not in the repo), results:
- The sheet page carries its service addresses as settings in the HTML (data-config: authUrl,
  CHARACTER_SERVICE, GAME_DATA_SERVICE, diceServiceUrl, ddbApiUrl, baseUrl, getMessagesUrl). Rewriting those
  + a small fetch/XHR reroute for leftovers is enough for the sheet itself. The big program files still
  load straight from media.dndbeyond.com.
- 3D dice need two more catches, because media.dndbeyond.com only allows www.dndbeyond.com to fetch:
  dice pictures (img with crossOrigin) and the dice workers' own fetches (shim prepended to
  /dice/mobile/*Worker*.js, which passes through the proxy).
- The game-log websocket opens directly from the foreign origin (no proxy needed).
- The DM login gets canEdit=true on characters owned by other accounts: the sheet is in edit mode.
- VERIFIED: sheet rendered, one Acrobatics roll with 3D dice, sent deferred + fulfilled, stored in the game
  log as character "Elf Wizard" (posted under the DM's user id). Also rendered inside a cross-site iframe
  in real Chrome 157 and Edge 157 (title, skills, websocket open; no D&D Beyond cookie in the browser).
- Requests seen through the proxy: auth-service cobalt-token; character-service character/v5/*
  (character, rule-data, featureflag, characters/list, vehicles, infusions, party inventory);
  gamedata-service; dice-service; api.dndbeyond.com campaigns; game-log-rest getmessages; www /app, /dice,
  /avatars, /content. api.dndbeyond.com/bi/events answers 403 (analytics, irrelevant).
NOT tested yet: through the Cloudflare tunnel inside Owlbear, Firefox/Safari, several players at once,
long sessions, other tabs of the sheet (spells, inventory, level-up), D&D Beyond's cookie banner (appears
in the frame; would reappear every session because the tunnel address changes).
OPEN DECISIONS (user): everyone acts with the DM's account (who may open/edit what; relay must restrict
to the campaign's sheets), dice settings are the DM's for everybody, account/ToS risk, whether Firefox
keeps the direct sheet, what the panel shows when the relay is off.

## Relay-served sheets built: extension 0.9.0, relay 0.11.0 (2026-11-13)
Decisions (user): everyone uses the sheets with the DM's login (friends only, editing each other's sheets
is accepted); ALL self-login removed (Sign in button, cookie warnings, "My characters"); cookie banner
removed; ↻ = the panel's own list of the campaign's characters (D&D Beyond's campaign page was checked:
unstyled through the relay and it is the DM view with Edit Campaign / invite / remove controls);
relay off = note in the panel + ↗ to D&D Beyond in a normal tab; Campaign button opens a browser tab.
- Relay: aiohttp server on the tunnel port serves BOTH the panel websocket (/?k=secret, unchanged) and
  the sheets. Sheet page keeps D&D Beyond's own path: /characters/<id>?k=<secret> (the sheet program reads
  the path; a /s/<secret>/ prefix on the page gave an empty sheet). Everything the page then loads uses
  /s/<secret>/... : /s/<secret>/__p/<host>/<path> = a D&D Beyond service, /s/<secret>/<path> = www file.
  Public static paths (/app, /content, /dice, /avatars, media/images hosts) need no secret and get no login.
- Allow-list: page only for campaign characters; auth-service /v1/cobalt-token; character-service
  /character/* with every characterId (path, query, JSON body; 0 = none) in the campaign; gamedata,
  dice-service; api /campaigns/...<campaignId>; game-log-rest getmessages for the campaign; api /bi/*
  answered 204 locally. Refusals are logged once each in the relay log.
- Known gap (told the user, accepted): the DM's short-lived cobalt token reaches the players' browsers.
- Panel: PREF.char = picked character id; frame = relaySheetUrl(code, id); reloads on relay code change,
  relay coming back, and DM HP edits; "off" note over the frame while the relay is not live.
- VERIFIED locally: sheet, spells/inventory tabs, sidebar, roll with 3D dice (arrives in the relay's roll
  feed), HP change (relay sees it in 1 s), refusals (wrong code, foreign character, account page), embedded
  cross-site in real Chrome 157 and Edge 157 (no cookies, no banner), built exe serves.
- NOT verified yet: through the Cloudflare tunnel in a real Owlbear room, Firefox/Safari, several players
  at once, sessions longer than a few minutes, level-up/builder pages.
- Noted: D&D Beyond's own header (with its Sign in link) is still part of the page; its links lead to
  the relay's "not available" note.

## Fixes after the first Owlbear test: extension 0.9.1, relay 0.11.1 (2026-11-13)
User tested 0.9.0 / 0.11.0 in Owlbear through the tunnel: the sheet loads and works. Reported:
- Gray circle at the top left while the relay is off: the status dot has class "off" (relay state) and
  the new note over the frame used the same class name. Note renamed to .nosheet.
- Top of the sheet (character name) covered by D&D Beyond's site header: the header's script is a module
  on media.dndbeyond.com, which only allows www.dndbeyond.com (CORS), so it never ran; the header kept
  its 66 px default while the sheet header sits at a fixed 47 px. The relay now rewrites that script's
  src to go through itself; with the script running the sheet header is placed below the site header
  (verified at 440 and 550 px). Side effects: the header menu shows the DM's account name/menu (its links
  are refused by the relay), and the script asks auth-service-stg (staging) for a token, which is refused.
- Panel should start at the character selection, not with the last sheet: openId (per session) decides
  what the frame shows; PREF.char only marks the last-used character in the list.
- Relay-off note for the DM no longer appends "Start Beyond Relay..." to notes like "Wrong relay code".

## Sheet reloaded every 4 min 20 s: fixed in extension 0.9.3, relay 0.11.2 (2026-11-13)
Cause (confirmed in the user's relay.log: "Sheet opened" 1-2 s after every "Refreshing session token"):
the relay reconnects its game-log socket with a fresh token every ttl-40 s and reported that as
connected=false then true; the panel reloaded the frame whenever the relay "came back" (!wasLive).
- Panel: never reloads because the relay came back. The frame is (re)loaded only when its address changes
  (first pick, new relay code) or on force (picked again from the list, DM changed that character's HP).
  A "not live" shorter than 20 s is ignored (no note over the frame). Verified with simulated state flips.
- Relay: a planned token renewal is no longer reported as disconnected (verified with ttl forced to 70 s:
  two renewals, only connected=true statuses sent).
- Extension 0.9.2 before that: default zoom 100% (browsers on the old saved default 0.8 move over once).

## Panel size by pulling the corner: extension 0.9.4 (2026-11-15)
User report: for some friends the sheet was not in the mobile layout. Measured through the test relay
(desktop browser, frames of different sizes): D&D Beyond decides by the frame width only, mobile up to
767, tablet 768-1023, desktop from 1024; the height plays no role (250-900 tested). Frame width = panel
width / zoom. Why the friends got 768 or more is NOT known (no screenshot yet; "it was fine two days ago"
and "all Owlbear panels look big for them" do not fit a zoom explanation).
User decision: keep only the 440 x 900 size, drop the compact / tall / wide button, add free sizing.
- Corner grip (bottom right): pointer travel -> OBR.action.setWidth/setHeight, min 280 x 240, max
  OBR.viewport size, saved per browser as PREF.w / PREF.h. Old PREF.size is dropped (all start 440 x 900).
- Other extensions (Tracks 400 wide, Dice 375 x 700, Outliner 250 x 129) also use fixed numbers; Owlbear
  has no user resizing of its own (docs: only setWidth/setHeight).
- Verified outside Owlbear only (drag maths, minimum, toolbar fits at 280). NOT verified: how Owlbear
  follows the pull (smoothness, caps, pointer leaving the panel while shrinking).

## NPC with a monster stat block under its own name: extension 0.9.5 (2026-11-29)
User wish: the battle list said "Kobold Warrior" for an NPC. Before, changing the name after picking a
monster dropped the stat block. Now a picked monster (UI.pick with id) stays attached while the name box
is edited: no new search, line "Stats: <monster> x" under the add row (x = mUnpick: drop it and search
again). Battle list, stat block header ("Grishnak  Kobold Warrior - CR 1/8") and rolls use the typed name.
Verified locally with the test relay (pick Kobold Warrior, rename, add, open stat block, unpick); no roll
was sent in the test. Renaming an entry that is already in the battle list is NOT built.

## Monster sources beside D&D Beyond, read by add-ons: extension 0.10.0 (2026-12-02)
User's design: relay untouched; no format rules in the main code; a readers/ folder in the extension with
one code add-on per format (5e.tools reader as the example); no Open5e.
- readers/5etools.js, readers/box.js (worker a reader runs in), readers/index.json, readers/README.md (the
  reader standard and the common stat block), sources.js (source list in localStorage "bio-sources", files
  kept in Cache API "bio-sources-v1", fetches files for readers, checks everything a reader returns).
- Panel: gear section "Monster sources"; Battle search lists hits from all sources with a source tag;
  battle entries of such monsters carry monsterId "x:<source id>:<monster id>".
- Verified: the reader's copy resolution equals the 5e.tools site's own for all 4,684 monsters (1,146
  copies), run inside the site's page on its own data; action/trait texts equal the site's plain text for
  23,085 of 23,121 entries (the 3 notations behind the rest fixed afterwards); local panel flow
  add source > search > pick > add > stat block.
- NOT verified: rolls (stand-in monsterId "0" to the relay; D&D Beyond's reaction unknown), the File...
  button, anything inside real Owlbear.
- Facts: 5e.tools answers programs with a Cloudflare check and sends no cross-site header; the GitHub copy
  5etools-mirror-3/5etools-src does (data/bestiary/, 114 files, 12 MB). Mirrors 1 and 2 were removed by one
  Wizards of the Coast takedown notice of 2024-08-07.

## Monster sources as a switch list: extension 0.10.1 (2026-12-02)
User: nobody should type an address for a format that belongs to one source; base readers come with the
extension; settings for sources with an individual link or account follow when such a reader exists.
- readers/index.json: each reader names its sources ({ name, address }); the hint field is gone.
- Gear settings: the name/format/address fields, Add and File... are removed; every offered source is a
  row with a switch (off by default), its status and a refetch button. Which are on stays in localStorage
  "bio-sources" with the same ids as in 0.10.0, so a source added by hand in 0.10.0 shows as on.
- sources.js: offered(), setOn(); add() and addFile() stay for later per-DM sources (no control uses
  addFile now).
- Verified locally (outside Owlbear): an entry stored by 0.10.0 shows as on and takes the offered name;
  off empties the stored list and the kept files; on fetches again and ends at "4684 monsters"; search
  shows the hits with the source tag; after a page reload nothing is fetched again.
- Still NOT verified: rolls for these monsters, anything inside real Owlbear.

## Relay 0.11.3: monster search with the DM's login; code shown when the address answers (2026-12-03)
Why: the user wants an NPC = existing monster + own action (Blepp = Kobold Warrior + Booming Blade). Made as a
homebrew monster on D&D Beyond; the relay did not find it. And: first connections sometimes took 80-100 s.
- Measured (monster service): without login only accessType 1 (free) has data and homebrew is not found.
  With the access key (Bearer, no cookie needed): 1 = free, 2 = the DM's own homebrew, 3 = from a book the
  account can open, all with full stats (58 of 102 hits in five searches became open); 4 = locked, no data.
  A homebrew monster's text arrives without the editor's [rollable] markup; the existing text reader made
  Booming Blade into hit +4, 1d4+2 piercing, 1d8 thunder. A blank last paragraph gave an empty action: skipped now.
- Relay: http_json(login=True) for search and get; OPEN_ACCESS = (1, 2, 3); entries() skips empty paragraphs.
- Measured (tunnel): the name of a new quick tunnel is "no such name" at 0 s and existed after 2 s in one run,
  8 s in another. The zone's "no such name" answer may be cached 60 s (SOA minimum 60). A question asked through
  this PC's name service right at 0 s kept failing for more than 60 s; asked only after the name existed it
  resolved at once and a panel-style wss connection through the tunnel took 0.09 s.
- Relay: tunnel_wait() before the code is shown: asks the zone's own name servers directly (UDP, found once
  through 1.1.1.1 / 8.8.8.8), then requests /s/ping by IP and waits for the relay's own refusal page. It never
  asks the PC's name service. Cap 60 s; if the name servers can't be asked, the code is shown after a short wait.
  The log line "Public address ready" now says how long it took.
- The relay log (2026-11-08 to 12-03) showed no tunnel errors; first connection 6-44 s after the address on 14
  starts, 84 s and 96 s on two starts (12-02, 12-03). Not known: whether on those two the name was late or
  something asked early. A friend's own relay shares nothing with this one.
- NOT verified: a roll posted as a homebrew monster in a real session; the macOS/Linux builds.

## Guest players: extension 0.11.0, relay 0.12.0 (2026-12-15)
Why: one player has their sheet on play5e.net (free builder, custom classes); the user wants to play together
with D&D Beyond staying the engine. The user does not need the sheet embedded (the site sends X-Frame-Options
DENY anyway), only the rolls, fed into Beyond through the relay; "only for private use and if it breaks we fix it".
- Measured in a real session between two tabs (play5e DM table + player sheet), then repeated with our own
  code as the DM side:
  - Server: Supabase (auth, rest, realtime) + Vercel. Guest sign-in is anonymous. Calls from another origin are
    answered (CORS *), except /api/relay-credentials (TURN fallback): preflight 405.
  - Session: rpc open_session(p_peer) -> code + channel; beat_session every 120 s keeps it; close_session ends
    it. find_session(code) on the player side. The player's browser remembers the session (dnd.sessions.v1).
  - Introduction: private realtime channel "session:<channel>"; presence {peerId, userId, role, since, at,
    keyId, sig}; broadcast "signal" {kind offer|answer|refuse, to, from, link, attempt, mode, sdp, ts, nonce,
    keyId, sig}. Signatures: ECDSA P-256 / SHA-256 over JSON.stringify of a fixed list of fields; each device
    registers its public key in table device_keys (key_id = SHA-256 of the raw key); rpc device_key reads one.
    The player offers, the DM side answers; SDP goes out whole after ICE gathering (max 2.5 s).
  - Direct line: WebRTC data channel "campaign" (negotiated, id 0), STUN only in the test. Text JSON:
    ["v", version] first, both ways; the sheet hangs up on any version text but its own.
    ["q", n, "hello", {e, d, s, c, pn, cn}] -> ["r", n, 1, {name, rules, shops, have, d}]; d: 0 = "no content
    word list", then names come in full. ["n","b",[seq, sheet changes, events]] -> ["n","a",[seq,[],[]]].
    Long messages come in pieces ["c", id, i, n, text].
  - Short codes: "~N" = word N (base 36) of a fixed list of 413 words in the site's script; the version text is
    "1.<hash of that list>.<hash of the event wordings>" (seen: 1.vsr8qo.1w1qfkd; our hash of the copied list
    gives vsr8qo). Event row: [kind, id, time in base 36, pattern number, payload].
  - Roll payload: {label, total, modifier, detail: [{die, value, dropped?}], mode?, character}. Labels seen:
    "Strength", "Athletics", "Constitution save", "Battleaxe attack", "Battleaxe slashing damage",
    "... damage (crit)", "Second Wind healing", "Initiative". Advantage sends both d20 with one marked dropped.
- Built: guests/ (index.json, README.md with the module contract and the one roll shape, play5e.js,
  play5e-words.js, test.html), guests.js (offers, switches, runs, checks every roll), bg.js (DM: runs the
  modules, shows each roll in the room log at once, sends "post-roll" to a relay >= 0.12.0, same id so the
  copy from Beyond is not shown twice), panel gear settings "Guest players" (switch, code, join link).
  Relay: post_roll() = a finished roll into the game log with the verified two messages (deferred, then
  fulfilled after 4 s), entity monster/"0"; types as in real rolls incl. "heal", kind "" or "critical hit";
  the same roll id is never sent twice. monster_roll() now builds its message through the same function.
- The version text: the module echoes the sheet's own text if its middle part matches the copied word list;
  if the last part differs from the tested one it says so in the settings. If the middle part differs it
  refuses and asks for an update.
- Verified (local test page + real play5e site, 2026-12-15): session opened from localhost; sheet joined by
  link; check, save, skill, attack with advantage / disadvantage, critical damage, two-handed damage,
  initiative, healing all arrived with the right numbers and show in the roll log; reload of our page keeps
  the code and the sheet reconnects (11 s); reload of the sheet reconnects (2.5 s); six minutes with no DM
  side, then picked up again; a session held 12 minutes with the sheet connected (beat_session answered true);
  a second tab is refused by the lock; switch off -> close_session 204 and the sheet says "the DM ended the
  session". Relay: the program builds; post_roll against a
  stand-in game log: messages have the same fields and types as a real monster roll from relay-raw.jsonl.
- NOT verified: anything in real Owlbear (background page, storage inside Owlbear's frame, the LOCAL broadcast
  between panel and background page for this feature); a roll with stand-in id "0" in real D&D Beyond; spell
  rolls; more than one guest; a second Owlbear tab of the DM (a lock should keep it to one); how long a code
  lives unused; players behind strict networks (no TURN).

## Guests in the party list and the battle tracker: extension 0.11.1 (2026-12-15)
Why: the user expected a guest's initiative in the battle tracker and the guest in the party list.
- Measured on the real sheet: the whole sheet (change with an empty path) carries hitPoints {current,
  temporary, bonusMax}; damage sends the changes [["hitPoints","current"],10] and [["hitPoints","temporary"],0]
  plus an "hp" event {kind, amount, hpBefore, hpAfter, tempBefore, tempAfter, max, character}. The maximum is
  only in that event (the site works it out from its rules), so it is unknown until the first one.
- Built: a module reports players as {id, name, player, hp, temp, max} and rolls carry char (the site's
  character id). Room entry "guest-party" written by the DM's background page; a guest's id in the room is
  guest:<module>:<character id>. Party tab: guest rows first, marked "guest · play5e", HP read-only. Battle:
  a guest's initiative roll adds or updates a player row (the 0.11.0 "fill a row with the same name" is gone).
- Verified in the local test page with the real sheet: guest listed with 12 HP, after 3 damage (1 temporary)
  10/12; initiative 15 put Testo into the order as a player row; no DM hit point buttons on guest rows.
- NOT verified: the same inside real Owlbear; armor class and conditions of guests are not read.

## Party card for characters from another site: extension 0.11.2 (2026-12-15)
Why (user): not called "guest" in the party; the source may be shown; same card as the other characters, without
hit point buttons.
- Measured on the real sheet: changes arrive as [["inspiration"], true], [["conditions"], ["Prone","Poisoned"]],
  [["deathSaves","successes"], 2], [["hitPoints","current"], 0]; classes [{classId, level}]. Numbers the site
  works out from its rules are NOT sent: the sheet shows armor class 19 and Strength 17 while the data holds
  chain mail 16 + shield 2 (the Defense style gives the 19th) and Strength 15 (race bonus added by the site). So
  armor class, passive scores and speed can't be read, and working them out here would mean copying the rules.
- Built: the module keeps name, classes, hitPoints, conditions, inspiration, deathSaves, exhaustion and reports
  players as {id, name, player, cls, hp, temp, max, conditions, insp, ds}; party entries carry `source`; one card
  builder for both kinds ("Fighter 1 · play5e"); battle rows show conditions and death saves too.
- Verified locally with the real sheet: card after reload of our page; inspiration, two conditions, 0 HP "dying",
  death saves 2/1, healed to 12/12; sheet tab left -> card gone at once, battle row stays.
- Tunnel check the same day (user: connecting is sometimes slow although the code is pasted at once): a throwaway
  quick tunnel, name known at the zone's name server 3.9 s after it was printed; the built-in browser, retrying a
  dead older address every 5 s like the extension, opened a socket to the new address 155 ms after "ready". Not
  reproduced on this PC in that browser; the relay log has one case today of 4 min 45 s between "ready" and
  "Owlbear connected". The relay does not log failed tries and the extension keeps no timing, so the cause is open.

## Roll names with a note at the end: extension 0.11.4 (2026-12-15)
- Found while making the guide's screenshots: with the Poisoned condition the sheet names its rolls
  "Strength (disadvantage: Poisoned)" and "Initiative (disadvantage: Poisoned)" (payload seen, mode "disadvantage").
  The module took the whole text as the name, so such an initiative roll did not reach the battle tracker and a
  check was shown as a plain roll. readLabel() now cuts notes of the forms "(exhaustion -N)" and
  "(advantage: ...)" / "(disadvantage: ...)" from the end.
- Verified locally with the real sheet: initiative with Poisoned updates the battle row; "str check" in the log.
- docs/play5e-guide.pdf (+ .html, img/): a three-page guide with screenshots from the local test page.
