#!/usr/bin/env python3
"""Beyond Relay - shows your D&D Beyond campaign's dice rolls inside Owlbear Rodeo.

Only the DM runs this. It opens a small window: paste the campaign link, click "Sign in to D&D Beyond"
and log in normally in the window that opens. The relay keeps the session, listens to the campaign's
game log (the same feed the D&D Beyond website uses) and hands every roll to the "Beyond in Owlbear"
extension in the Owlbear tab on this computer through a local connection (ws://127.0.0.1:8790).
Players install nothing.

Settings are saved in beyond-relay.json next to this program and never leave this computer.
Unofficial D&D Beyond endpoints: may break when they change things.
Run with --console for a terminal-only mode.
"""
import asyncio
import base64
import json
import queue
import re
import secrets
import subprocess
import sys
import threading
import time
import uuid
import urllib.error
import urllib.request
from collections import deque
from datetime import datetime
from pathlib import Path

try:
    import aiohttp
    import websockets
    from aiohttp import web
except ImportError:  # pragma: no cover
    print("Missing dependency: run  pip install aiohttp websockets pywebview")
    sys.exit(1)

for _s in (sys.stdout, sys.stderr):  # Windows consoles default to a legacy code page
    try:
        if _s: _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

VERSION = "0.12.0"
DDB = "https://www.dndbeyond.com"
AUTH_URL = "https://auth-service.dndbeyond.com/v1/cobalt-token"
WS_URL = "wss://game-log-api-live.dndbeyond.com/v1"
NAMEID_CLAIM = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier"
ROLL_EVENT = "dice/roll/fulfilled"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
FROZEN = getattr(sys, "frozen", False)
HERE = Path(sys.executable).parent if FROZEN else Path(__file__).parent
CONFIG = HERE / "beyond-relay.json"
RAWLOG = HERE / "relay-raw.jsonl"        # last raw roll messages, for debugging the format
LOGFILE = HERE / "relay.log"            # everything the window log shows, for troubleshooting
LOGIN_RESULT = HERE / ".login-result"    # handed from the login window process to the main window
DEFAULT_PORT = 8790
ICON_PNG_B64 = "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"  # relay/icon-64.png, made by branding/make_logo.py
COOKIE_HELP = (
    "Manual alternative: paste the value of your D&D Beyond 'CobaltSession' cookie.\n\n"
    "Firefox:  open dndbeyond.com, press F12, tab 'Storage', 'Cookies', 'https://www.dndbeyond.com',\n"
    "          row 'CobaltSession' - copy its Value.\n"
    "Chrome / Edge:  open dndbeyond.com, press F12, tab 'Application', 'Cookies',\n"
    "          'https://www.dndbeyond.com', row 'CobaltSession' - copy its Value."
)

EVENTS = queue.Queue()          # messages from worker threads to the window
RECENT = deque(maxlen=30)       # normalized rolls, replayed to a panel when it connects
SEEN = deque(maxlen=2000)       # message ids, to drop replays after a reconnect
CLIENTS = set()                 # connected Owlbear panels
STATE = {"connected": False, "campaignId": "", "userId": "", "error": ""}


def emit(kind, payload):
    EVENTS.put((kind, payload))
    if kind != "log":
        return
    line = f"[{datetime.now():%Y-%m-%d %H:%M:%S}] {payload}"
    if sys.stdout:
        try:
            print(line, flush=True)
        except Exception:
            pass
    try:  # relay.log next to the program, for troubleshooting (rotated at 1 MB)
        if LOGFILE.exists() and LOGFILE.stat().st_size > 1_000_000:
            LOGFILE.replace(LOGFILE.with_suffix(".log.1"))
        with LOGFILE.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def log(text): emit("log", text)
def status(text, ok=None): emit("status", (text, ok))


# ---------------------------------------------------------------- config
def parse_campaign(text):
    m = re.search(r"campaigns/(\d+)", text or "") or re.fullmatch(r"\s*(\d+)\s*", text or "")
    return m.group(1) if m else ""


def clean_cookie(text):
    c = re.sub(r"^\s*CobaltSession=", "", text or "").strip().strip(";").strip()
    return c if len(c) >= 20 else ""


def load_config():
    if CONFIG.exists():
        try:
            return json.loads(CONFIG.read_text())
        except Exception:
            pass
    return {"campaignId": "", "cobalt": "", "port": DEFAULT_PORT}


def save_config(cfg):
    CONFIG.write_text(json.dumps(cfg, indent=2))


# ---------------------------------------------------------------- D&D Beyond auth
def fetch_token(cobalt):
    req = urllib.request.Request(AUTH_URL, data=b"{}", method="POST", headers={
        "Cookie": f"CobaltSession={cobalt}", "Content-Type": "application/json", "User-Agent": UA,
        "Accept": "application/json", "Origin": DDB, "Referer": DDB + "/",
    })
    with urllib.request.urlopen(req, timeout=20) as r:
        body = json.loads(r.read().decode())
    token, ttl = body.get("token"), int(body.get("ttl") or 300)
    if not token:
        raise RuntimeError(f"no token in response: {body}")
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    claims = json.loads(base64.urlsafe_b64decode(payload).decode())
    return token, ttl, str(claims.get(NAMEID_CLAIM) or "")


# ---------------------------------------------------------------- party hit points (read-only)
_TOKEN_CACHE = {"token": "", "until": 0.0}


def cached_token(cobalt):
    if time.time() < _TOKEN_CACHE["until"]:
        return _TOKEN_CACHE["token"]
    token, ttl, _ = fetch_token(cobalt)
    _TOKEN_CACHE.update(token=token, until=time.time() + ttl - 30)
    return token


def ddb_get(url, cobalt):
    req = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {cached_token(cobalt)}", "Cookie": f"CobaltSession={cobalt}",
        "User-Agent": UA, "Accept": "application/json", "Referer": DDB + "/",
    })
    with urllib.request.urlopen(req, timeout=20) as r:
        body = json.loads(r.read().decode())
    return body.get("data", body) if isinstance(body, dict) else body


def campaign_character_ids(cfg):
    """IDs of the active characters in the campaign (the DM's session can read this)."""
    data = ddb_get(f"{DDB}/api/campaign/stt/active-short-characters/{cfg['campaignId']}", cfg["cobalt"])
    items = data if isinstance(data, list) else (data or {}).get("characters") or []
    ids = []
    for it in items:
        cid = it.get("id") or it.get("characterId") if isinstance(it, dict) else None
        if cid:
            ids.append(str(cid))
    return ids


def ability_score(c, stat_id, sub_type):
    over = next((s.get("value") for s in c.get("overrideStats") or [] if s.get("id") == stat_id), None)
    if over is not None:
        return over
    score = next((s.get("value") for s in c.get("stats") or [] if s.get("id") == stat_id), None) or 10
    score += next((s.get("value") for s in c.get("bonusStats") or [] if s.get("id") == stat_id), None) or 0
    sets = []
    for lst in (c.get("modifiers") or {}).values():
        for m in lst or []:
            if m.get("subType") == sub_type and m.get("type") == "bonus" and isinstance(m.get("value"), (int, float)):
                score += m["value"]
            elif m.get("subType") == sub_type and m.get("type") == "set" and isinstance(m.get("value"), (int, float)):
                sets.append(m["value"])  # e.g. Amulet of Health
    return max([score] + sets)


def hit_points(c):
    """Same numbers the D&D Beyond sheet shows: current / max (+ temporary)."""
    level = sum(int(x.get("level") or 0) for x in c.get("classes") or []) or 1
    if c.get("overrideHitPoints") is not None:
        mx = int(c["overrideHitPoints"])
    else:
        con_mod = (ability_score(c, 3, "constitution-score") - 10) // 2
        mx = int(c.get("baseHitPoints") or 0) + int(c.get("bonusHitPoints") or 0) + con_mod * level
        for lst in (c.get("modifiers") or {}).values():
            for m in lst or []:
                if m.get("type") != "bonus" or not isinstance(m.get("value"), (int, float)) or m.get("dice"):
                    continue  # dice-based "hit-points" entries are healing potions etc., not max HP
                if m.get("subType") == "hit-points-per-level":
                    mx += int(m["value"]) * level
                elif m.get("subType") == "hit-points":
                    mx += int(m["value"])
    cur = max(0, mx - int(c.get("removedHitPoints") or 0))
    ds = c.get("deathSaves") or {}
    return {"entityId": str(c.get("id")), "name": c.get("name") or "?", "hp": cur, "max": mx,
            "temp": int(c.get("temporaryHitPoints") or 0), "dead": bool(ds.get("failCount", 0) >= 3),
            "stable": bool(ds.get("isStabilized"))}


PARTY = {"chars": [], "ids": [], "roster_at": 0.0, "written": {}, "fresh_until": {}}
EVENT_TYPES_SEEN = set()
HP_URL = "https://character-service.dndbeyond.com/character/v5/life/hp/damage-taken"
HP_LOCK = asyncio.Lock()
# Batch character summaries, as used by D&D Beyond's own map tool: one request for the whole party,
# HP already computed by D&D Beyond (current / maximum / temp).
SCDS_URL = "https://character-service-scds.dndbeyond.com/v2/characters"
POLL_SECONDS = 5
CHAR_UPDATE_EVENT = "character-sheet/character-update/fulfilled"


def character_changed(entity_id):
    """D&D Beyond reported that this character was saved: read it now instead of waiting for the next poll."""
    wake = PARTY.get("wake")
    if entity_id and wake is not None:
        PARTY["pending"].add(str(entity_id))
        wake.set()


def scds_summaries(ids, cobalt):
    req = urllib.request.Request(SCDS_URL, data=json.dumps({"characterIds": [int(i) for i in ids]}).encode(), method="POST", headers={
        "Authorization": f"Bearer {cached_token(cobalt)}", "Content-Type": "application/json", "Accept": "application/json",
        "User-Agent": UA, "Origin": DDB, "Referer": DDB + "/",
    })
    with urllib.request.urlopen(req, timeout=20) as r:
        body = json.loads(r.read().decode() or "{}")
    return body.get("foundCharacters") or [], [str(x) for x in body.get("queuedIds") or []], [str(x) for x in body.get("notFoundIds") or []]


def summary_to_char(sm):
    hpi = sm.get("hitPointInfo") or {}
    ds = sm.get("deathSaveInfo") or {}
    conds = [(x.get("name") if isinstance(x, dict) else str(x)) for x in sm.get("conditions") or []]
    ci = sm.get("castingInfo") or {}
    dcs = sorted({int(x.get("value")) for x in ci.get("saveDcs") or [] if x.get("value") is not None})
    walk = next((x.get("distance") for x in sm.get("speeds") or [] if str(x.get("name", "")).lower() == "walking"), None)
    classes = " / ".join(f"{c.get('name')} {c.get('level')}" for c in sm.get("classes") or [] if c.get("name"))
    return {"entityId": str(sm.get("characterId")), "name": sm.get("name") or "?",
            "hp": int(hpi.get("current") or 0), "max": int(hpi.get("maximum") or 0), "temp": int(hpi.get("temp") or 0),
            "dead": int(ds.get("failCount") or 0) >= 3, "stable": int(ds.get("successCount") or 0) >= 3,
            "conditions": [c for c in conds if c],
            # stats for the Party and Battle tabs, as D&D Beyond reports them
            "ac": sm.get("armorClass"), "cls": classes, "level": sm.get("level"),
            "pp": sm.get("passivePerception"), "pins": sm.get("passiveInsight"), "pinv": sm.get("passiveInvestigation"),
            "dc": dcs, "speed": walk, "insp": bool(sm.get("inspiration")),
            "senses": [f"{x.get('name')} {x.get('distance')}".strip() for x in sm.get("senses") or [] if x.get("name")],
            "ds": [int(ds.get("successCount") or 0), int(ds.get("failCount") or 0)]}


def ddb_put(url, payload, cobalt):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method="PUT", headers={
        "Authorization": f"Bearer {cached_token(cobalt)}", "Cookie": f"CobaltSession={cobalt}", "User-Agent": UA,
        "Content-Type": "application/json", "Accept": "application/json", "Origin": DDB, "Referer": DDB + "/",
    })
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode() or "{}")


def apply_hp_change(c, delta, temp, mx=None):
    """5e rules on D&D Beyond's stored values. delta < 0: damage (temporary HP absorb it first);
    delta > 0: healing (up to max); temp: set temporary HP. Returns (removedHitPoints, temporaryHitPoints).
    mx: D&D Beyond's maximum HP for this character (from its summary); computed only if unknown."""
    if mx is None:
        mx = hit_points(c)["max"]
    removed = int(c.get("removedHitPoints") or 0)
    tmp = int(c.get("temporaryHitPoints") or 0)
    if temp is not None:
        tmp = max(0, int(temp))
    if delta:
        d = int(delta)
        if d < 0:
            dmg = -d
            soak = min(tmp, dmg)
            tmp -= soak
            removed = min(mx, removed + dmg - soak)
        else:
            removed = max(0, removed - d)
    return removed, tmp


async def change_hp(entity_id, delta, temp):
    """DM-side hit point change from Owlbear, written to D&D Beyond (re-read right before writing)."""
    cfg = STATE.get("cfg")
    if not cfg or not re.fullmatch(r"\d+", entity_id or ""):
        return {"ok": False, "error": "relay not ready"}
    if entity_id not in PARTY["ids"] and entity_id not in {x["entityId"] for x in PARTY["chars"]}:
        return {"ok": False, "error": "not a character of this campaign"}
    url = f"https://character-service.dndbeyond.com/character/v5/character/{entity_id}"
    async with HP_LOCK:
        try:
            c = await asyncio.to_thread(ddb_get, url, cfg["cobalt"])  # authoritative stored values right before writing
            known = next((x for x in PARTY["chars"] if x["entityId"] == entity_id), None)
            mx = known["max"] if known and known.get("max") else None
            removed, tmp = apply_hp_change(c, delta, temp, mx)
            resp = await asyncio.to_thread(ddb_put, HP_URL, {"characterId": int(entity_id), "removedHitPoints": removed,
                                                             "temporaryHitPoints": tmp}, cfg["cobalt"])
            # D&D Beyond answers with the stored values; use them instead of a second read.
            data = (resp or {}).get("data") or {}
            log(f"  stored damage {c.get('removedHitPoints') or 0} / temp {c.get('temporaryHitPoints') or 0} -> sent {removed} / {tmp}; D&D Beyond answered {data}")
            removed = int(data.get("removedHitPoints", removed)); tmp = int(data.get("temporaryHitPoints", tmp))
            if known and mx:
                fresh = dict(known, hp=max(0, mx - removed), temp=tmp)
            else:
                c["removedHitPoints"], c["temporaryHitPoints"] = removed, tmp
                fresh = hit_points(c)
            PARTY["written"][entity_id] = time.time()
        except urllib.error.HTTPError as e:
            msg = f"D&D Beyond refused the change (HTTP {e.code})"
            log(msg); return {"ok": False, "error": msg}
        except Exception as e:
            log(f"HP change failed: {e}"); return {"ok": False, "error": str(e)}
    chars = [fresh if x["entityId"] == entity_id else x for x in PARTY["chars"]]
    if fresh["entityId"] not in {x["entityId"] for x in chars}:
        chars.append(fresh)
    PARTY["chars"] = sorted(chars, key=lambda x: x["name"].lower())
    what = f"set temp HP {temp}" if temp is not None and not delta else (f"{-int(delta)} damage" if int(delta or 0) < 0 else f"healed {int(delta or 0)}")
    log(f"{fresh['name']}: {what} -> {fresh['hp']}/{fresh['max']}" + (f" +{fresh['temp']} temp" if fresh["temp"] else ""))
    await send_all({"type": "party", "chars": PARTY["chars"]})
    return {"ok": True, "char": fresh}


async def party_watch(cfg):
    """Keeps the party's hit points current: reads a character right away when D&D Beyond announces a
    change to it, and reads the whole party in one batch request every few seconds as a safety net."""
    PARTY["wake"], PARTY["pending"] = asyncio.Event(), set()
    batch_at = 0.0
    while True:
        try:
            if time.time() - PARTY["roster_at"] > 300 or not PARTY["ids"]:
                PARTY["ids"] = await asyncio.to_thread(campaign_character_ids, cfg)
                PARTY["roster_at"] = time.time()
            seen = {r["entityId"] for r in RECENT if r.get("entityType") == "character"}
            ids = list(dict.fromkeys(PARTY["ids"] + sorted(seen)))
            asked_at, got = time.time(), {}
            announced = sorted(PARTY["pending"]); PARTY["pending"].clear()
            # Announced changes: the full character is current within about a second (the batch summary lags ~2 s).
            for cid in announced:
                try:
                    got[cid] = hit_points(await asyncio.to_thread(ddb_get, f"https://character-service.dndbeyond.com/character/v5/character/{cid}", cfg["cobalt"]))
                except Exception as e:
                    log(f"Could not read character {cid}: {e}")
            if time.time() - batch_at >= POLL_SECONDS:
                batch_at = time.time()
                found, queued, missing = await asyncio.to_thread(scds_summaries, ids, cfg["cobalt"])
                for sm in found:
                    ch = summary_to_char(sm)
                    got.setdefault(ch["entityId"], ch)  # a fresh full read of an announced character wins
                # D&D Beyond reports these as not (yet) in its summary store: read them in full instead.
                for cid in queued + missing:
                    if cid in ids and cid not in got:
                        try:
                            got[cid] = hit_points(await asyncio.to_thread(ddb_get, f"https://character-service.dndbeyond.com/character/v5/character/{cid}", cfg["cobalt"]))
                        except Exception as e:
                            log(f"Could not read character {cid}: {e}")
            async with HP_LOCK:
                current = {x["entityId"]: x for x in PARTY["chars"]}
                merged = dict(current)
                for cid, x in got.items():
                    # A DM edit that landed while we were asking is newer than what we got: keep it.
                    if cid in current and PARTY["written"].get(cid, 0) >= asked_at - 1:
                        continue
                    # Keep the fresher full read of an announced character over a lagging batch summary.
                    if cid in current and PARTY["fresh_until"].get(cid, 0) > time.time() and cid not in announced:
                        continue
                    if cid in current:  # a full read carries only HP: keep the other known fields
                        x = {**current[cid], **x} if "ac" not in x else x
                    merged[cid] = x
                for cid in announced:
                    PARTY["fresh_until"][cid] = time.time() + 4
                chars = sorted((merged[c] for c in merged if c in ids or c in got), key=lambda x: x["name"].lower())
                view = lambda cs: json.dumps(cs, sort_keys=True)
                if view(chars) != view(PARTY["chars"]):
                    PARTY["chars"] = chars
                    log(("Party HP (announced change): " if announced else "Party HP: ") +
                        ", ".join(f"{x['name']} {x['hp']}/{x['max']}" + (f"+{x['temp']}" if x["temp"] else "") for x in chars))
                    await send_all({"type": "party", "chars": chars})
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log(f"Party HP update failed: {e}")
        try:  # sleep until the next batch read, or until D&D Beyond announces a change
            await asyncio.wait_for(PARTY["wake"].wait(), timeout=max(0.5, POLL_SECONDS - (time.time() - batch_at)))
            PARTY["wake"].clear()
        except asyncio.TimeoutError:
            pass


# ---------------------------------------------------------------- login window (runs as its own process)
def run_login():
    """Opens D&D Beyond's sign-in page in an embedded browser window and waits for the session cookie."""
    import os
    try:
        import webview
    except ImportError:
        return 2
    # Sign-in providers (Google, Apple, Twitch, ...) open a pop-up that must stay linked to the page that
    # opened it. pywebview would send it to the system browser or load it in place (both break the
    # login), so on Windows the request is left unhandled: the Edge engine then opens a proper pop-up.
    try:
        from webview.platforms import edgechromium
        edgechromium.EdgeChrome.on_new_window_request = lambda self, sender, args: None
    except Exception:
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = False
    found, closed = {}, {"v": False}
    limit = int(os.environ.get("RELAY_LOGIN_TIMEOUT", "900"))  # seconds

    def poll(w):
        for _ in range(limit):
            time.sleep(1)
            if closed["v"]:
                break
            try:
                for jar in w.get_cookies():
                    for name, morsel in jar.items():
                        if name == "CobaltSession" and len(morsel.value) >= 20:
                            found["v"] = morsel.value
            except Exception:
                pass
            if found:
                break
        try:
            w.destroy()
        except Exception:
            pass

    w = webview.create_window("Sign in to D&D Beyond", f"{DDB}/sign-in?returnUrl=%2Fmy-campaigns", width=640, height=780)
    w.events.closed += lambda: closed.__setitem__("v", True)
    # Own browser profile next to the program, so it never collides with another WebView2 user,
    # and the login is remembered for the next time.
    webview.start(poll, w, private_mode=False, storage_path=str(HERE / ".webview"))
    if found:
        LOGIN_RESULT.write_text(found["v"])
    os._exit(0 if found else 1)  # no lingering helper process, whatever threads are left


def login_command():
    return [sys.executable, "--login"] if FROZEN else [sys.executable, str(Path(__file__).resolve()), "--login"]


# ---------------------------------------------------------------- public address (Cloudflare quick tunnel)
# Browsers no longer let an internet page connect to a program on the player's own computer, so the
# relay gets a temporary public https address through a Cloudflare "quick tunnel" (free, no account,
# no domain). The address changes every start; together with a per-run secret it forms the relay
# code the DM pastes into the extension.
TUNNEL = {"url": "", "proc": None}
TOKEN = secrets.token_urlsafe(9).replace("-", "x").replace("_", "y")
CF_NAME = "cloudflared.exe" if sys.platform == "win32" else "cloudflared"
CF_PIDFILE = HERE / ".cloudflared.pid"
TUNNEL_RE = re.compile(r"https://([a-z0-9-]+)\.trycloudflare\.com")


def relay_code():
    m = TUNNEL_RE.search(TUNNEL["url"] or "")
    return f"{m.group(1)}/{TOKEN}" if m else ""


def cf_asset():
    import platform
    arch = "arm64" if platform.machine().lower() in ("arm64", "aarch64") else "amd64"
    if sys.platform == "win32":
        return f"cloudflared-windows-{arch}.exe"
    if sys.platform == "darwin":
        return f"cloudflared-darwin-{arch}.tgz"
    return f"cloudflared-linux-{arch}"


def find_cloudflared():
    import shutil
    for p in (HERE / CF_NAME, Path(shutil.which("cloudflared") or ""),
              Path(r"C:\Program Files (x86)\cloudflared\cloudflared.exe"), Path(r"C:\Program Files\cloudflared\cloudflared.exe")):
        if str(p) not in ("", ".") and p.is_file():
            return p
    return None


def download_cloudflared():
    """Fetch Cloudflare's official tunnel helper from its GitHub releases and check the published SHA-256."""
    import hashlib, tarfile, io
    api = "https://api.github.com/repos/cloudflare/cloudflared/releases/latest"
    with urllib.request.urlopen(urllib.request.Request(api, headers={"User-Agent": UA, "Accept": "application/vnd.github+json"}), timeout=30) as r:
        rel = json.loads(r.read().decode())
    name = cf_asset()
    asset = next((a for a in rel.get("assets", []) if a.get("name") == name), None)
    if not asset:
        raise RuntimeError(f"no {name} in cloudflared release {rel.get('tag_name')}")
    with urllib.request.urlopen(urllib.request.Request(asset["browser_download_url"], headers={"User-Agent": UA}), timeout=300) as r:
        data = r.read()
    digest = str(asset.get("digest") or "")
    if digest.startswith("sha256:") and hashlib.sha256(data).hexdigest() != digest.split(":", 1)[1]:
        raise RuntimeError("checksum mismatch, download discarded")
    if name.endswith(".tgz"):
        with tarfile.open(fileobj=io.BytesIO(data)) as t:
            member = next(m for m in t.getmembers() if m.name.endswith("cloudflared"))
            data = t.extractfile(member).read()
    target = HERE / CF_NAME
    target.write_bytes(data)
    target.chmod(0o755)
    return target


def kill_stale_tunnel():
    """A relay that was killed hard can leave its tunnel helper running; stop that one (and only that one)."""
    try:
        pid = int(CF_PIDFILE.read_text().strip())
    except Exception:
        return
    try:
        if sys.platform == "win32":
            out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/FO", "CSV", "/NH"], capture_output=True, text=True).stdout
            if "cloudflared" in out.lower():
                subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)
        else:
            import os, signal
            os.kill(pid, signal.SIGTERM)
    except Exception:
        pass
    CF_PIDFILE.unlink(missing_ok=True)


# A new tunnel name does not exist for the first seconds (measured 2026-12-03: "no such name" at 0 s, there
# at 2 s). "No such name" may be kept for 60 s by every name cache that hears it (the zone says so), and on
# the DM's PC a question asked that early kept failing for 60-100 s: the slow first connections. So the
# relay code is only shown once the name exists and a request through it reaches this relay, and the check
# must not go through the PC's own name service: it asks the zone's name servers directly and then
# connects by IP.
TUNNEL_WAIT = 60  # seconds
PUBLIC_DNS = ("1.1.1.1", "8.8.8.8")
_ZONE_NS = []


def _dns_name(buf, pos):
    out, jumped, end = [], False, pos
    while True:
        n = buf[pos]
        if n == 0:
            pos += 1
            break
        if n & 0xC0 == 0xC0:
            if not jumped:
                end = pos + 2
            pos, jumped = ((n & 0x3F) << 8) | buf[pos + 1], True
            continue
        out.append(buf[pos + 1:pos + 1 + n].decode("ascii", "replace"))
        pos += 1 + n
    return ".".join(out), (end if jumped else pos)


def dns_ask(server, name, qtype, recurse, timeout=2.0):
    """One question over UDP to one name server. Returns the answers: IPs (type 1, A) or names (type 2, NS)."""
    import socket, struct
    q = struct.pack(">HHHHHH", secrets.randbelow(65536), 0x0100 if recurse else 0, 1, 0, 0, 0)
    q += b"".join(bytes([len(p)]) + p.encode() for p in name.rstrip(".").split(".")) + b"\0" + struct.pack(">HH", qtype, 1)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        s.sendto(q, (server, 53))
        buf, _ = s.recvfrom(4096)
    _flags, qd, an = struct.unpack(">HHH", buf[2:8])
    pos = 12
    for _ in range(qd):
        _, pos = _dns_name(buf, pos)
        pos += 4
    out = []
    for _ in range(an):
        _, pos = _dns_name(buf, pos)
        typ, _cls, _ttl, ln = struct.unpack(">HHIH", buf[pos:pos + 10])
        pos += 10
        if typ == 1 and ln == 4:
            out.append(socket.inet_ntoa(buf[pos:pos + 4]))
        elif typ == 2:
            out.append(_dns_name(buf, pos)[0])
        pos += ln
    return out


def zone_servers():
    """Addresses of the name servers that hold the tunnel names (asked once per run from a public resolver)."""
    if not _ZONE_NS:
        for pub in PUBLIC_DNS:
            try:
                for n in dns_ask(pub, "trycloudflare.com", 2, True):
                    _ZONE_NS.extend(dns_ask(pub, n, 1, True)[:1])
            except Exception:
                continue
            if _ZONE_NS:
                break
    return _ZONE_NS


def tunnel_answers(host):
    """True when the name exists at its own name servers and a request through it reaches this relay (its
    own refusal page comes back: an address under /s/ without this run's secret is always refused).
    None when the name servers can't be asked from here."""
    import socket, ssl
    servers = zone_servers()
    if not servers:
        return None
    ips = []
    for ns in servers[:2]:
        try:
            ips = dns_ask(ns, host, 1, False)
            break
        except Exception:
            continue
    else:
        return None
    if not ips:
        return False
    try:
        with socket.create_connection((ips[0], 443), timeout=6) as raw, \
                ssl.create_default_context().wrap_socket(raw, server_hostname=host) as s:
            s.sendall(f"GET /s/ping HTTP/1.1\r\nHost: {host}\r\nUser-Agent: {UA}\r\nConnection: close\r\n\r\n".encode())
            data = b""
            while len(data) < 8000:
                chunk = s.recv(4096)
                if not chunk:
                    break
                data += chunk
    except Exception:
        return False
    return b"Beyond Relay" in data


async def tunnel_wait(url):
    """Waits until the new address answers. Returns a short note for the log."""
    host, t0, blind = url.split("//", 1)[1], time.time(), 0
    while time.time() - t0 < TUNNEL_WAIT:
        ok = await asyncio.to_thread(tunnel_answers, host)
        if ok:
            return f"answered after {round(time.time() - t0)} s"
        if ok is None:
            blind += 1
            if blind >= 3:  # no way to ask from this network: give the name a moment, then show the code
                await asyncio.sleep(4)
                return "could not be checked from this network"
        await asyncio.sleep(1)
    return f"no answer through it within {TUNNEL_WAIT} s; showing the code anyway"


async def run_tunnel(port):
    """Keeps a quick tunnel to the local endpoint open; restarts it (with a new address) if it drops."""
    kill_stale_tunnel()
    exe = find_cloudflared()
    if not exe:
        status("Downloading Cloudflare's tunnel helper (one time, about 40 MB)...")
        try:
            exe = await asyncio.to_thread(download_cloudflared)
            log(f"Tunnel helper saved as {exe.name}")
        except Exception as e:
            msg = f"Could not download the tunnel helper: {e}"
            log(msg); status(msg, False); return
    while True:
        flags = {"creationflags": 0x08000000} if sys.platform == "win32" else {}  # CREATE_NO_WINDOW
        proc = await asyncio.create_subprocess_exec(str(exe), "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{port}",
                                                    stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE, **flags)
        TUNNEL["proc"] = proc
        CF_PIDFILE.write_text(str(proc.pid))
        try:
            while True:
                line = await proc.stderr.readline()
                if not line:
                    break
                m = TUNNEL_RE.search(line.decode(errors="replace"))
                if m and m.group(0) != TUNNEL["url"]:
                    note = await tunnel_wait(m.group(0))  # the code is only shown once the address answers
                    TUNNEL["url"] = m.group(0)
                    log(f"Public address ready: {TUNNEL['url']} ({note})")
                    emit("code", relay_code())
            await proc.wait()
        except asyncio.CancelledError:
            stop_tunnel()
            raise
        TUNNEL["url"] = ""
        emit("code", "")
        log("Tunnel closed; opening a new one (the relay code will change)")
        await asyncio.sleep(5)


def stop_tunnel():
    p = TUNNEL.get("proc")
    if p and p.returncode is None:
        try:
            p.terminate()
        except Exception:
            pass
    TUNNEL["proc"] = None
    CF_PIDFILE.unlink(missing_ok=True)


# ---------------------------------------------------------------- roll normalisation
def normalize(m):
    d = m.get("data") or {}
    ctx = d.get("context") or {}
    rolls = []
    for r in d.get("rolls") or []:
        res = r.get("result") or {}
        dn = r.get("diceNotation") or {}
        dice = []
        for s in dn.get("set") or []:
            die_type = s.get("dieType") or "d?"
            if s.get("dice"):
                for die in s["dice"]:
                    dice.append({"d": die_type, "v": die.get("dieValue"), "kept": die.get("isKept", die.get("kept", True))})
            else:
                for _ in range(int(s.get("count") or 0)):
                    dice.append({"d": die_type, "v": None, "kept": True})
        vals = res.get("values") or []
        if dice and all(x["v"] is None for x in dice) and vals:
            for i, x in enumerate(dice):
                if i < len(vals):
                    x["v"] = vals[i]
        notation = r.get("diceNotationStr") or "+".join(f"{s.get('count', 1)}{s.get('dieType', '')}" for s in dn.get("set") or [])
        const = res.get("constant", dn.get("constant"))
        if const:
            notation += f"{const:+d}" if isinstance(const, int) else f"+{const}"
        rolls.append({"type": r.get("rollType"), "kind": r.get("rollKind"), "notation": notation,
                      "total": res.get("total"), "text": res.get("text"), "dice": dice})
    try:
        t = int(m.get("dateTime") or 0)
    except (TypeError, ValueError):
        t = 0
    return {"type": "roll", "id": d.get("rollId") or m.get("id"), "t": t or int(time.time() * 1000), "who": ctx.get("name") or "?",
            "entityId": str(ctx.get("entityId") or m.get("entityId") or ""), "entityType": ctx.get("entityType") or m.get("entityType"),
            "action": d.get("action") or "", "userId": str(m.get("userId") or ""), "rolls": rolls,
            # scope "userId" = sent to one person only (the DM): never shown to the players in Owlbear either
            "hidden": (m.get("messageScope") or ctx.get("messageScope")) == "userId"}


# ---------------------------------------------------------------- monsters (D&D Beyond's monster service)
# Asked with the DM's login (the same access key the sheets use). accessType per monster id, measured
# 2026-12-03: 1 = free, 2 = the DM's own homebrew monster, 3 = from a book the account can open; all three
# come with full stats. 4 = not available to this account (name only; HP/AC come back as 0). Without a
# login only 1 is open and homebrew monsters are not found at all. Lookups (CR -> proficiency bonus,
# stat/skill/movement names) come from D&D Beyond's own config. Parsing coverage measured over all 668
# free monsters (see PLAN.md).
OPEN_ACCESS = (1, 2, 3)
MONSTER_API = "https://monster-service.dndbeyond.com/v1/Monster"
CONFIG_URL = f"{DDB}/api/config/json"
_LOOKUPS = {}
_MONSTERS = {}  # id -> raw monster, for this run


def http_json(url, timeout=20, login=False):
    headers = {"User-Agent": UA, "Accept": "application/json"}
    cobalt = (STATE.get("cfg") or {}).get("cobalt") if login else None
    if cobalt:
        try:
            headers["Authorization"] = f"Bearer {cached_token(cobalt)}"
        except Exception as e:  # no access key right now: ask without login (free monsters only)
            log(f"Monster request without login: {e!r}")
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


def lookups():
    if not _LOOKUPS:
        c = http_json(CONFIG_URL, 60)
        _LOOKUPS.update(
            pb={x["id"]: x.get("proficiencyBonus") or 2 for x in c.get("challengeRatings") or []},
            cr={x["id"]: x.get("value") for x in c.get("challengeRatings") or []},
            stat={x["id"]: x.get("key") for x in c.get("stats") or []},
            skill={x["name"].lower(): x.get("stat") for x in c.get("abilitySkills") or []},
            move={x["id"]: x.get("name") for x in c.get("movements") or []})
    return _LOOKUPS


def cr_text(cr_id):
    v = lookups()["cr"].get(cr_id)
    if v is None:
        return ""
    return {0.125: "1/8", 0.25: "1/4", 0.5: "1/2"}.get(v, str(int(v)) if float(v).is_integer() else str(v))


def _mod(score):
    return (int(score or 10) - 10) // 2


def _plain(fragment):
    import html as _html
    return _html.unescape(re.sub(r"<[^>]+>", "", fragment or "")).replace("\xa0", " ").strip()


def monster_init(m):
    st = {s.get("statId"): s.get("value") for s in m.get("stats") or []}
    return m["initiativeBonus"] if m.get("initiativeBonus") is not None else _mod(st.get(2))


def monster_search(q):
    from urllib.parse import quote
    q = (q or "").strip()
    if len(q) < 2:
        return {"ok": True, "items": []}
    j = http_json(f"{MONSTER_API}?search={quote(q)}&skip=0&take=30", login=True)
    acc = j.get("accessType") or {}
    items = []
    for m in j.get("data") or []:
        free = acc.get(str(m.get("id"))) in OPEN_ACCESS and bool(m.get("stats"))
        if free:
            _MONSTERS[str(m["id"])] = m
        items.append({"id": str(m.get("id")), "name": m.get("name") or "?", "cr": cr_text(m.get("challengeRatingId")),
                      "legacy": bool(m.get("isLegacy")), "locked": not free,
                      "hp": m.get("averageHitPoints") if free else None, "ac": m.get("armorClass") if free else None,
                      "init": monster_init(m) if free else None})
    ql = q.lower()
    items.sort(key=lambda x: (x["locked"], x["name"].lower() != ql, not x["name"].lower().startswith(ql), x["name"].lower(), x["legacy"]))
    return {"ok": True, "items": items[:20]}


# One pass over an entry's text: "+4 to hit" / "Attack Roll: +4" become attack buttons, every dice
# expression becomes a dice button ("5 (1d6 + 2) slashing damage" -> damage, type slashing).
TOKEN_RE = re.compile(r"(?P<hit>[+\-−]\d+)(?= to hit)|(?<=Attack Roll: )(?P<hit2>[+\-−]\d+)"
                      r"|(?P<dice>\b\d+d\d+(?:\s*[+\-−]\s*\d+)?)")
DMG_AFTER = re.compile(r"\)?\s*([A-Za-z]+) damage")
RECHARGE_RE = re.compile(r"Recharge (\d)(?:\s*[–\-]\s*6)?", re.I)


def segments(text):
    out, pos = [], 0
    for mt in TOKEN_RE.finditer(text):
        if mt.start() > pos:
            out.append(text[pos:mt.start()])
        if mt.group("dice"):
            expr = re.sub(r"\s+", "", mt.group("dice")).replace("−", "-")
            dm = DMG_AFTER.match(text, mt.end())
            out.append({"dice": expr, "dmg": dm.group(1).lower() if dm else ""})
        else:
            out.append({"hit": int((mt.group("hit") or mt.group("hit2")).replace("−", "-"))})
        pos = mt.end()
    if pos < len(text):
        out.append(text[pos:])
    return out


def entries(fragment):
    out = []
    for raw in re.findall(r"<p>(.*?)</p>", fragment or "", re.S):
        nm = re.search(r"<strong>\s*(?:<em>)?\s*(.*?)\s*(?:</em>)?\s*</strong>", raw, re.S)
        name = _plain(nm.group(1)).rstrip(".").strip() if nm else ""
        text = _plain(raw)
        if name and text.startswith(name):
            text = text[len(name):].lstrip(". ").strip()
        if not name and not text:  # an empty paragraph, e.g. a blank last line in a homebrew monster
            continue
        rc = RECHARGE_RE.search(name)
        out.append({"name": name, "parts": segments(text), "recharge": int(rc.group(1)) if rc else None})
    return out


def monster_sheet(m):
    L = lookups()
    pb = L["pb"].get(m.get("challengeRatingId"), 2)
    st = {s.get("statId"): s.get("value") or 10 for s in m.get("stats") or []}
    prof = {s.get("statId"): s.get("bonusModifier") or 0 for s in m.get("savingThrows") or []}
    abilities = [{"key": L["stat"].get(i, str(i)), "score": st.get(i, 10), "mod": _mod(st.get(i, 10)),
                  "save": _mod(st.get(i, 10)) + (pb + prof[i] if i in prof else 0), "prof": i in prof} for i in range(1, 7)]
    skills = []
    for part in _plain(m.get("skillsHtml")).split(","):  # what D&D Beyond prints; parses for all 417 free monsters with skills
        sm = re.fullmatch(r"\s*([A-Za-z ]+?)\s*([+\-−])\s*(\d+)\s*", part)
        if sm:
            skills.append({"name": sm.group(1), "bonus": int(sm.group(3)) * (-1 if sm.group(2) != "+" else 1)})
    speed = ", ".join((f"{L['move'].get(x.get('movementId'), '')} " if x.get("movementId") != 1 else "") + f"{x.get('speed')} ft"
                      + (f" {x['notes']}" if x.get("notes") else "") for x in m.get("movements") or [])
    groups = [{"title": "Traits", "items": entries(m.get("specialTraitsDescription"))}]
    for field, title in (("actionsDescription", "Actions"), ("bonusActionsDescription", "Bonus actions"),
                         ("reactionsDescription", "Reactions"), ("legendaryActionsDescription", "Legendary actions"),
                         ("mythicActionsDescription", "Mythic actions")):
        groups.append({"title": title, "items": entries(m.get(field))})
    return {"id": str(m.get("id")), "name": m.get("name"), "url": m.get("url"), "cr": cr_text(m.get("challengeRatingId")), "pb": pb,
            "ac": m.get("armorClass"), "acNote": (m.get("armorClassDescription") or "").strip(), "hp": m.get("averageHitPoints"),
            "hd": (m.get("hitPointDice") or {}).get("diceString"), "speed": speed, "init": monster_init(m),
            "pp": m.get("passivePerception"), "senses": _plain(m.get("sensesHtml")), "legacy": bool(m.get("isLegacy")),
            "abilities": abilities, "skills": skills, "groups": [g for g in groups if g["items"]]}


def monster_get(mid):
    mid = str(mid or "")
    if not re.fullmatch(r"\d+", mid):
        return {"ok": False, "error": "no monster id"}
    m = _MONSTERS.get(mid)
    if not m:
        j = http_json(f"{MONSTER_API}/{mid}", login=True)
        acc = j.get("accessType")
        m = j.get("data") or {}
        if (isinstance(acc, dict) and acc.get(mid) not in (None,) + OPEN_ACCESS) or not m.get("stats"):
            return {"ok": False, "error": "this monster is not available to you on D&D Beyond"}
        _MONSTERS[mid] = m
    return {"ok": True, "monster": monster_sheet(m)}


# ---------------------------------------------------------------- monster rolls into D&D Beyond's game log
# Same message D&D Beyond's own map tool sends (verified 2026-11-12): first "dice/roll/deferred" (open
# sheets with shared dice animate it in 3D), then the stored "dice/roll/fulfilled" with the same rollId.
# A DM sheet that animated it files its own copy (same rollId): every reader dedupes by rollId.
DICE_RE = re.compile(r"^(\d*)d(\d+)(?:([+-])(\d+))?$")
DIE_SIDES = {4, 6, 8, 10, 12, 20, 100}
DICE_SETTLE = 4  # seconds between the animation message and the result, as in the verified test
ROLL_TYPES = {"to hit", "damage", "check", "save", "roll"}  # the types seen in real D&D Beyond rolls
# A roll that was already made somewhere else (a guest player's sheet on another site) goes into the game
# log with the same two messages. The types and kinds allowed are the ones in 295 real D&D Beyond rolls
# (relay-raw.jsonl, 2026-12): "heal" comes from healing spells, "critical hit" from critical damage. No
# roll with advantage was among them, so that form is not built here. Such a roll belongs to nothing
# D&D Beyond knows; it is sent like a monster's with the stand-in id "0".
POST_TYPES = ROLL_TYPES | {"heal"}
POST_KINDS = {"", "critical hit"}
STAND_IN = "0"
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
POSTED = deque(maxlen=500)  # roll ids taken by post-roll, so the same roll is never sent twice


def roll_dice(expr):
    mt = DICE_RE.match(re.sub(r"\s+", "", str(expr or "")).replace("−", "-").lower())
    if not mt:
        raise ValueError(f"not a dice expression: {expr}")
    n, sides = int(mt.group(1) or 1), int(mt.group(2))
    const = int(mt.group(4) or 0) * (-1 if mt.group(3) == "-" else 1)
    if not (1 <= n <= 40) or sides not in DIE_SIDES:
        raise ValueError(f"unsupported dice: {expr}")
    vals = [secrets.randbelow(sides) + 1 for _ in range(n)]
    text = "+".join(map(str, vals)) + (f"+{const}" if const > 0 else f"{const}" if const < 0 else "")
    return {"diceNotation": {"constant": const, "set": [{"count": n, "dice": [{"dieType": f"d{sides}", "dieValue": v} for v in vals],
                                                         "dieType": f"d{sides}", "operation": 0}]},
            "result": {"constant": const, "text": text, "total": sum(vals) + const, "values": vals}}


def given_dice(dice, modifier):
    """Dice that were already rolled, in the form D&D Beyond's own rolls have: one set per die size."""
    if not isinstance(dice, list) or not 1 <= len(dice) <= 40:
        raise ValueError("no dice in the roll")
    if isinstance(modifier, bool) or not isinstance(modifier, int) or abs(modifier) > 999:
        raise ValueError(f"not a modifier: {modifier}")
    sets, vals = [], []
    for d in dice:
        sides, value = (d.get("sides"), d.get("value")) if isinstance(d, dict) else (None, None)
        if sides not in DIE_SIDES or isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= sides:
            raise ValueError(f"not a die result: {d}")
        st = next((x for x in sets if x["dieType"] == f"d{sides}"), None)
        if not st:
            st = {"count": 0, "dice": [], "dieType": f"d{sides}", "operation": 0}
            sets.append(st)
        st["count"] += 1
        st["dice"].append({"dieType": f"d{sides}", "dieValue": value})
        vals.append(value)
    text = "+".join(map(str, vals)) + (f"+{modifier}" if modifier > 0 else f"{modifier}" if modifier < 0 else "")
    return {"diceNotation": {"constant": modifier, "set": sets},
            "result": {"constant": modifier, "text": text, "total": sum(vals) + modifier, "values": vals}}


def roll_message(entity_id, name, action, rtype, kind, r, hidden, roll_id):
    game, user = str(STATE["campaignId"]), str(STATE["userId"])
    scope, target = ("userId", user) if hidden else ("gameId", game)
    return {
        "data": {"action": action, "context": {"entityId": entity_id, "entityType": "monster", "messageScope": scope,
                                               "messageTarget": target, "name": name, "avatarUrl": None},
                 "rollId": roll_id, "rolls": [{"diceNotation": r["diceNotation"], "rollKind": kind, "rollType": rtype, "result": r["result"]}],
                 "setId": "00101"},
        "dateTime": str(int(time.time() * 1000)), "entityId": entity_id, "entityType": "monster", "eventType": ROLL_EVENT,
        "gameId": game, "id": str(uuid.uuid4()), "messageScope": scope, "messageTarget": target,
        "persist": True, "source": "Web", "userId": user,
    }


async def post_roll(req):
    gws = STATE.get("gamews")
    if not gws or not STATE["connected"]:
        return {"ok": False, "error": "Beyond Relay is not connected to D&D Beyond right now"}
    name, action = str(req.get("name") or "Guest")[:60], str(req.get("action") or "")[:60]
    rtype = req.get("rollType") if req.get("rollType") in POST_TYPES else "roll"
    kind = req.get("rollKind") if req.get("rollKind") in POST_KINDS else ""
    try:
        r = given_dice(req.get("dice"), req.get("modifier") or 0)
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    roll_id = str(req.get("rollId") or "")
    if not UUID_RE.fullmatch(roll_id):
        roll_id = str(uuid.uuid4())
    if roll_id in SEEN or roll_id in POSTED:
        return {"ok": True, "repeat": True}
    POSTED.append(roll_id)
    payload = roll_message(STAND_IN, name, action, rtype, kind, r, bool(req.get("hidden")), roll_id)
    deferred = json.loads(json.dumps(payload))
    deferred.update(eventType="dice/roll/deferred", persist=False, id=str(uuid.uuid4()))
    try:
        await gws.send(json.dumps(deferred))
    except Exception as e:
        return {"ok": False, "error": f"could not send the roll to D&D Beyond: {e}"}
    roll = normalize(payload)
    asyncio.get_running_loop().create_task(fulfil_later(payload, roll))
    return {"ok": True, "roll": roll}


async def monster_roll(req):
    gws = STATE.get("gamews")
    if not gws or not STATE["connected"]:
        return {"ok": False, "error": "Beyond Relay is not connected to D&D Beyond right now"}
    mid, name, action = str(req.get("monsterId") or ""), str(req.get("name") or "Monster")[:60], str(req.get("action") or "")[:60]
    rtype = req.get("rollType") if req.get("rollType") in ROLL_TYPES else "roll"
    if not re.fullmatch(r"\d+", mid):
        return {"ok": False, "error": "no monster id"}
    try:
        r = roll_dice(req.get("dice"))
    except ValueError as e:
        return {"ok": False, "error": str(e)}
    payload = roll_message(mid, name, action, rtype, "", r, bool(req.get("hidden")), str(uuid.uuid4()))
    deferred = json.loads(json.dumps(payload))
    deferred.update(eventType="dice/roll/deferred", persist=False, id=str(uuid.uuid4()))
    try:
        await gws.send(json.dumps(deferred))
    except Exception as e:
        return {"ok": False, "error": f"could not send the roll to D&D Beyond: {e}"}
    roll = normalize(payload)
    asyncio.get_running_loop().create_task(fulfil_later(payload, roll))
    return {"ok": True, "roll": roll}


async def fulfil_later(payload, roll):
    await asyncio.sleep(DICE_SETTLE)
    gws = STATE.get("gamews")
    try:
        await gws.send(json.dumps(payload))
    except Exception as e:
        log(f"Could not store the roll in D&D Beyond: {e}")
    if roll["id"] not in SEEN:  # not yet echoed by the DM's own open sheet
        SEEN.append(roll["id"])
        RECENT.append(roll)
        log(describe(roll) + (" (hidden)" if roll.get("hidden") else ""))
        await send_all(roll)


def describe(roll):
    parts = []
    for r in roll["rolls"]:
        dice = ",".join(str(x["v"]) for x in r["dice"] if x["v"] is not None)
        parts.append(f"{r['type'] or 'roll'} {r['total']} ({r['notation']}{': ' + dice if dice else ''})")
    return f"{roll['who']} - {roll['action'] or 'roll'}: " + "; ".join(parts)


# ---------------------------------------------------------------- local server (Owlbear side): panel connection
async def send_all(obj):
    if not CLIENTS:
        return
    msg = json.dumps(obj)
    for ws in list(CLIENTS):
        try:
            await ws.send_str(msg)
        except Exception:
            CLIENTS.discard(ws)


async def panel_socket(request):
    # Reachable from the internet through the tunnel, so only clients that know this run's secret get in.
    ws = web.WebSocketResponse(heartbeat=25, max_msg_size=1_000_000)
    await ws.prepare(request)
    if not secrets.compare_digest(request.query.get("k", ""), TOKEN):
        await ws.close(code=4001, message=b"wrong relay code")
        return ws
    CLIENTS.add(ws)
    log(f"Owlbear connected ({len(CLIENTS)} tab{'s' if len(CLIENTS) != 1 else ''})")
    try:
        await ws.send_str(json.dumps({"type": "hello", "version": VERSION, "campaignId": STATE["campaignId"],
                                      "connected": STATE["connected"], "recent": list(RECENT), "party": PARTY["chars"]}))
        async for frame in ws:
            if frame.type != aiohttp.WSMsgType.TEXT:
                continue
            try:
                msg = json.loads(frame.data)
            except Exception:
                continue
            if not isinstance(msg, dict):
                continue
            t = msg.get("type")
            if t == "hp":
                log(f"HP request from Owlbear: {json.dumps({k: msg.get(k) for k in ('entityId', 'delta', 'temp', 'src', 'reqId')})}")
                result = await change_hp(str(msg.get("entityId") or ""), msg.get("delta"), msg.get("temp"))
                await ws.send_str(json.dumps({"type": "hp-result", "reqId": msg.get("reqId"), **result}))
            elif t in ("monster-search", "monster-get", "monster-roll", "post-roll"):
                try:
                    if t == "monster-search":
                        result = await asyncio.to_thread(monster_search, msg.get("q"))
                    elif t == "monster-get":
                        result = await asyncio.to_thread(monster_get, msg.get("id"))
                    elif t == "post-roll":
                        result = await post_roll(msg)
                    else:
                        result = await monster_roll(msg)
                except urllib.error.HTTPError as e:
                    result = {"ok": False, "error": f"D&D Beyond answered HTTP {e.code}"}
                except Exception as e:
                    log(f"{t} failed: {e!r}")
                    result = {"ok": False, "error": str(e)}
                await ws.send_str(json.dumps({"type": "reply", "reqId": msg.get("reqId"), **result}))
    except Exception:
        pass
    finally:
        CLIENTS.discard(ws)
        log(f"Owlbear disconnected ({len(CLIENTS)} tab{'s' if len(CLIENTS) != 1 else ''})")
    return ws


# ---------------------------------------------------------------- character sheets served through the relay
# Chrome, Edge and the other Chromium browsers never send D&D Beyond's login cookie to a page that is
# embedded in another site (it has no SameSite attribute, so it counts as "Lax"): inside Owlbear a
# player can't be signed in there. So nobody signs in at all: the panel frames THIS program, which
# fetches the real sheet with the DM's login and passes it on. Everyone therefore uses the sheets with
# the DM's rights (D&D Beyond lets the DM edit the campaign's characters). Tested 2026-11-13, see PLAN.md.
#   https://<tunnel>/characters/<id>?k=<secret>     the sheet page (only characters of this campaign)
#   https://<tunnel>/s/<secret>/__p/<host>/<path>   a D&D Beyond service the sheet calls (allow-list below)
# What is changed in D&D Beyond's page: the service addresses in its settings point to the relay, a
# small script reroutes the requests the sheet still sends to dndbeyond.com (the 3D dice files are only
# handed out to D&D Beyond's own site), and the cookie-banner loader is removed. The game-log
# connection of the sheet goes straight to D&D Beyond.
LOGIN_HOSTS = {"auth-service.dndbeyond.com", "character-service.dndbeyond.com", "gamedata-service.dndbeyond.com",
               "dice-service.dndbeyond.com", "api.dndbeyond.com", "game-log-rest-live.dndbeyond.com"}
PUBLIC_HOSTS = {"media.dndbeyond.com", "images.dndbeyond.com"}   # public files, fetched without the login
PUBLIC_PATHS = ("/app/", "/content/", "/Content/", "/dice/", "/avatars/", "/attachments/")  # same, on www.dndbeyond.com
REFUSED = set()
KETCH_RE = re.compile(r"<script>(?:(?!</script>).)*?ketchcdn(?:(?!</script>).)*?</script>", re.S)
REROUTE_JS = r"""var P="__PRE__";function rw(u){try{var x=new URL(u,G.location.href);if(!/^https?:$/.test(x.protocol))return u;
if(x.origin===O)return x.pathname.indexOf(P+"/")===0?u:O+P+x.pathname+x.search;
if(/(^|\.)dndbeyond\.com$/.test(x.hostname)&&!/^fonts\./.test(x.hostname))
return (x.hostname==="www.dndbeyond.com"||x.hostname==="dndbeyond.com")?O+P+x.pathname+x.search:O+P+"/__p/"+x.hostname+x.pathname+x.search;}catch(e){}return u;}
var f=G.fetch;G.fetch=function(i,n){if(typeof i==="string"||i instanceof URL)i=rw(String(i));else if(i instanceof Request){var u=rw(i.url);if(u!==i.url)i=new Request(u,i);}return f.call(this,i,n);};
if(G.XMLHttpRequest){var o=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=[].slice.call(arguments);a[1]=rw(u);return o.apply(this,a);};}"""
PAGE_SHIM = ("<script>/* Beyond Relay: the sheet's requests to D&D Beyond go through the relay */(function(){var G=window,O=location.origin;"
             + REROUTE_JS +
             r"""var d=Object.getOwnPropertyDescriptor(HTMLImageElement.prototype,"src");
Object.defineProperty(HTMLImageElement.prototype,"src",{get:d.get,set:function(v){d.set.call(this,this.crossOrigin!=null?rw(v):v);},configurable:true,enumerable:true});
window.semaphore=[];window.ketch=function(){};})();</script>""")
WORKER_SHIM = "(function(){var G=self,O=self.location.origin;" + REROUTE_JS + "})();\n"


def sheet_pre():
    return f"/s/{TOKEN}"


def campaign_ids():
    return set(PARTY["ids"]) | {x["entityId"] for x in PARTY["chars"]}


def rewrite_sheet_html(html, pub):
    base = pub + sheet_pre()
    for h in LOGIN_HOSTS:
        html = html.replace(f"https://{h}", f"{base}/__p/{h}")
    html = html.replace("https://www.dndbeyond.com", base)
    # The site header's script is a module: D&D Beyond's file server only hands it to its own site, and
    # without it the header keeps its tall default and covers the top of the sheet on narrow screens.
    html = html.replace('src="https://media.dndbeyond.com/mega-menu/', f'src="{base}/__p/media.dndbeyond.com/mega-menu/')
    html = re.sub(r'((?:src|href)=")/(?!/)', lambda m: m.group(1) + sheet_pre() + "/", html)  # root-relative files
    html = KETCH_RE.sub("", html)  # the cookie-banner loader
    shim = PAGE_SHIM.replace("__PRE__", sheet_pre())
    return re.sub(r"<head([^>]*)>", lambda m: f"<head{m.group(1)}>{shim}", html, count=1)


def refuse(why, status=403, what=""):
    if what and what not in REFUSED:
        REFUSED.add(what)
        log(f"Sheet request refused: {what}")
    page = ("<!doctype html><meta charset=utf-8><body style='font:14px system-ui,sans-serif;padding:24px;background:#1f1f23;color:#eee'>"
            f"<b>Beyond Relay</b><p>{why}</p><p>Use &#8635; in the panel to go back to a character sheet.</p></body>")
    return web.Response(status=status, text=page, content_type="text/html")


def request_character_ids(request, rest, body):
    ids = set(re.findall(r"/character/v\d+/character/(\d+)", rest))
    if request.query.get("characterId"):
        ids.add(str(request.query["characterId"]))
    if body and "json" in (request.headers.get("Content-Type") or ""):
        try:
            data = json.loads(body)
            if isinstance(data, dict) and data.get("characterId") is not None:
                ids.add(str(data["characterId"]))
        except Exception:
            pass
    return ids


async def sheet_proxy(request):
    cfg = STATE.get("cfg")
    if not cfg or not STATE.get("http"):
        return refuse("Beyond Relay is still starting.", 503)
    raw, qs, method = request.rel_url.raw_path, request.rel_url.raw_query_string, request.method
    stale = "This relay code is no longer valid. The DM has to paste the current code in the panel settings."
    authed = raw.startswith(sheet_pre() + "/")
    if authed:
        raw = raw[len(sheet_pre()):]
    elif raw.startswith("/s/"):
        return refuse(stale)
    elif "k" in request.query:
        # The sheet page itself keeps D&D Beyond's own address (/characters/<id>): the sheet program
        # reads it to know what to show. Its secret comes as ?k=...
        if not secrets.compare_digest(request.query["k"], TOKEN):
            return refuse(stale)
        authed, qs = True, ""
    m = re.match(r"^/__p/([a-z0-9.-]+)(/.*)?$", raw)
    host, rest = (m.group(1), m.group(2) or "/") if m else ("www.dndbeyond.com", raw)
    body = await request.read() if request.can_read_body else None
    camp, login, page = str(STATE["campaignId"]), False, False
    what = f"{method} {host}{rest}"
    if host == "www.dndbeyond.com":
        cm = re.match(r"^/characters/(\d+)(/.*)?$", rest)
        if cm and authed and method == "GET":
            if cm.group(1) not in campaign_ids():
                return refuse("That character is not part of this campaign (or the relay hasn't read the campaign yet).", what=what)
            login = page = True
        elif rest == "/favicon.ico":
            return web.Response(status=204)
        elif not (method == "GET" and rest.startswith(PUBLIC_PATHS)):
            return refuse("This page isn't available through Beyond Relay.", what=what)
    elif host in PUBLIC_HOSTS:
        if method != "GET":
            return refuse("Not available through Beyond Relay.", what=what)
    elif host in LOGIN_HOSTS and authed:
        ok = True
        if host.startswith("auth-service"):
            ok = rest == "/v1/cobalt-token"
        elif host.startswith("api."):
            if rest.startswith("/bi/"):
                return web.Response(status=204)  # usage statistics: not forwarded
            ok = rest.startswith("/campaigns/") and f"/{camp}" in rest
        elif host.startswith("game-log-rest"):
            ok = rest == "/v1/getmessages" and request.query.get("gameId") == camp
        elif host.startswith("character-service"):
            ids = request_character_ids(request, rest, body) - {"0"}  # 0 = "no particular character"
            ok = rest.startswith("/character/") and ids <= campaign_ids()
            if not ok:
                what += f" (character ids {sorted(ids)}; body {(body or b'')[:200]!r})"
        if not ok:
            return refuse("Not available through Beyond Relay.", what=what)
        login = True
    else:
        return refuse("Not available through Beyond Relay.", what=what)

    headers = {"User-Agent": UA, "Accept": request.headers.get("Accept") or "*/*", "Referer": DDB + "/"}
    for k in ("Content-Type", "Authorization", "Accept-Language"):
        if request.headers.get(k):
            headers[k] = request.headers[k]
    for k, v in request.headers.items():
        kl = k.lower()
        if kl.startswith("x-") and not kl.startswith(("x-forwarded", "x-real")):
            headers[k] = v
    if login:
        headers["Cookie"] = f"CobaltSession={cfg['cobalt']}"
        if method != "GET" or request.headers.get("Origin"):
            headers["Origin"] = DDB
    url = f"https://{host}{rest}" + (f"?{qs}" if qs else "")
    try:
        async with STATE["http"].request(method, url, data=body or None, headers=headers, allow_redirects=True) as r:
            status_code, ctype, data = r.status, r.headers.get("Content-Type") or "application/octet-stream", await r.read()
    except asyncio.CancelledError:
        raise
    except Exception as e:
        log(f"Sheet request failed: {what}: {e!r}")
        return web.Response(status=502, text="Beyond Relay could not reach D&D Beyond")
    if page and status_code == 200 and "text/html" in ctype:
        pub = f"{request.headers.get('X-Forwarded-Proto') or request.scheme}://{request.host}"
        data = rewrite_sheet_html(data.decode("utf-8", "replace"), pub).encode("utf-8")
        cid = re.match(r"^/characters/(\d+)", rest).group(1)
        name = next((x["name"] for x in PARTY["chars"] if x["entityId"] == cid), cid)
        log(f"Sheet opened in Owlbear: {name}")
    elif host == "www.dndbeyond.com" and status_code == 200 and re.search(r"^/dice/.*[wW]orker[^/]*\.js$", rest):
        data = WORKER_SHIM.replace("__PRE__", sheet_pre()).encode() + data  # the dice workers fetch their files themselves
    resp = web.Response(status=status_code, body=data, headers={
        "Content-Type": ctype, "Cache-Control": "no-store" if login else "public, max-age=86400"})
    if len(data) > 2048 and re.match(r"text/|application/(json|javascript|x-javascript)|image/svg", ctype):
        resp.enable_compression()
    return resp


async def dispatch(request):
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return await panel_socket(request)
    if request.method == "OPTIONS":
        return web.Response(status=204)
    return await sheet_proxy(request)


async def set_status(connected, text, error=""):
    STATE["connected"], STATE["error"] = connected, error
    status(text, connected)
    await send_all({"type": "status", "connected": connected, "error": error, "campaignId": STATE["campaignId"]})


# ---------------------------------------------------------------- D&D Beyond game log client
async def game_log(cfg):
    backoff = [1, 2, 5, 10, 20, 30]
    attempt = 0
    renewing = False  # planned reconnect with a fresh session token: not reported as "disconnected"
    while True:
        if not renewing:
            await set_status(False, "Connecting to D&D Beyond...")
        renewing = False
        try:
            token, ttl, user_id = await asyncio.to_thread(fetch_token, cfg["cobalt"])
        except urllib.error.HTTPError as e:
            msg = f"D&D Beyond no longer accepts the saved session (HTTP {e.code}). Click 'Sign in to D&D Beyond' again."
            log(msg); emit("signin_needed", None); await set_status(False, msg, msg); return
        except Exception as e:
            msg = f"Could not reach D&D Beyond: {e}"
            log(msg); await set_status(False, msg, msg); await asyncio.sleep(backoff[min(attempt, len(backoff) - 1)]); attempt += 1; continue
        STATE["userId"] = user_id
        url = f"{WS_URL}?gameId={cfg['campaignId']}&userId={user_id}&stt={token}"
        lifetime = max(30, ttl - 40)  # reconnect with a fresh token before this one expires
        opened = time.time()
        try:
            async with websockets.connect(url, additional_headers={"Origin": DDB, "User-Agent": UA},
                                          ping_interval=20, ping_timeout=20, max_size=4 * 1024 * 1024) as ws:
                STATE["gamews"] = ws  # monster rolls are posted on this same connection
                await set_status(True, f"Connected. Listening to campaign {cfg['campaignId']} - roll something in D&D Beyond.")
                log(f"Connected to campaign {cfg['campaignId']} as user {user_id}")
                attempt = 0
                while True:
                    remaining = lifetime - (time.time() - opened)
                    if remaining <= 0:
                        log("Refreshing session token"); renewing = True; break
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=remaining)
                    except asyncio.TimeoutError:
                        continue
                    try:
                        m = json.loads(raw)
                    except Exception:
                        continue  # keepalive / non-json frame
                    if not isinstance(m, dict):
                        continue
                    et = str(m.get("eventType") or "")
                    ent = str(m.get("entityId") or ((m.get("data") or {}).get("context") or {}).get("entityId") or "")
                    if et == CHAR_UPDATE_EVENT:
                        cid = str((m.get("data") or {}).get("characterId") or ent)
                        log(f"D&D Beyond announced a change to character {cid}")
                        character_changed(cid)
                    if et and et != ROLL_EVENT:
                        if et not in EVENT_TYPES_SEEN:
                            EVENT_TYPES_SEEN.add(et)
                            log(f"Game log event type seen: {et} (entity {m.get('entityType')}:{ent}, data keys {sorted((m.get('data') or {}).keys())[:12]})")
                    if et != ROLL_EVENT or not m.get("id"):
                        continue
                    # D&D Beyond can deliver the same roll more than once (different message ids, same rollId).
                    key = (m.get("data") or {}).get("rollId") or m["id"]
                    if key in SEEN:
                        continue
                    SEEN.append(key)
                    if (m.get("data") or {}).get("__b20Override__") is True:
                        continue  # already bridged by Beyond20 on that player's side
                    try:
                        with RAWLOG.open("a", encoding="utf-8") as f:
                            f.write(raw.strip() + "\n")
                    except Exception:
                        pass
                    roll = normalize(m)
                    RECENT.append(roll)
                    log(describe(roll))
                    await send_all(roll)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log(f"Game log connection closed: {e!r}")
            await set_status(False, f"Connection lost, reconnecting... ({e.__class__.__name__})", str(e))
            if time.time() - opened > 15:
                attempt = 0
            await asyncio.sleep(backoff[min(attempt, len(backoff) - 1)])
            attempt += 1


async def relay_main(cfg):
    STATE["campaignId"] = str(cfg["campaignId"])
    STATE["cfg"] = cfg
    port = int(cfg.get("port") or DEFAULT_PORT)
    app = web.Application(client_max_size=8 * 1024 * 1024)
    app.router.add_route("*", "/{tail:.*}", dispatch)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", port).start()
    except OSError as e:
        await runner.cleanup()
        status(f"Port {port} is already in use (is another relay running?): {e}", False); return
    try:
        await web.TCPSite(runner, "::1", port).start()  # "localhost" means this address first on some systems
    except OSError:
        pass
    STATE["http"] = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=60))
    try:
        log(f"Local endpoint: http://127.0.0.1:{port}")
        await asyncio.gather(game_log(cfg), party_watch(cfg))
    finally:
        await STATE["http"].close()
        STATE["http"] = None
        await runner.cleanup()


TUNNEL_OFF = bool(__import__("os").environ.get("RELAY_NO_TUNNEL"))  # for local testing only


class Relay:
    """Runs the asyncio relay in a background thread; can be restarted with new settings.
    The tunnel lives for the whole run, so re-connecting to D&D Beyond keeps the same relay code."""
    def __init__(self):
        self.loop = asyncio.new_event_loop()
        self.task = None
        self.tunnel = None
        threading.Thread(target=self.loop.run_forever, daemon=True).start()

    def start(self, cfg):
        def _go():
            if self.task and not self.task.done():
                self.task.cancel()
            self.task = self.loop.create_task(relay_main(cfg))
            if not self.tunnel and not TUNNEL_OFF:
                self.tunnel = self.loop.create_task(run_tunnel(int(cfg.get("port") or DEFAULT_PORT)))
        self.loop.call_soon_threadsafe(_go)

    def stop(self):
        def _stop():
            for t in (self.task, self.tunnel):
                if t and not t.done():
                    t.cancel()
            stop_tunnel()
        try:
            self.loop.call_soon_threadsafe(_stop)
            time.sleep(0.5)  # let the tunnel helper terminate before the program exits
        except Exception:
            pass


# ---------------------------------------------------------------- window
def run_gui():
    import tkinter as tk
    from tkinter import ttk, messagebox, simpledialog

    cfg = load_config()
    relay = Relay()

    root = tk.Tk()
    root.title(f"Beyond Relay {VERSION}")
    try:  # window icon: the calligraphic B on a sheet (see branding/make_logo.py)
        root.iconphoto(True, tk.PhotoImage(data=ICON_PNG_B64))
    except Exception:
        pass
    root.minsize(580, 440)
    frm = ttk.Frame(root, padding=12)
    frm.pack(fill="both", expand=True)
    frm.columnconfigure(1, weight=1)

    ttk.Label(frm, text="Connects your D&D Beyond campaign to Owlbear: rolls, hit points, monsters and the character sheets. Keep this window open while playing.",
              wraplength=540).grid(row=0, column=0, columnspan=3, sticky="w", pady=(0, 10))

    ttk.Label(frm, text="Campaign link").grid(row=1, column=0, sticky="w")
    campaign_var = tk.StringVar(value=f"{DDB}/campaigns/{cfg['campaignId']}" if cfg.get("campaignId") else "")
    ttk.Entry(frm, textvariable=campaign_var).grid(row=1, column=1, columnspan=2, sticky="ew", pady=2)

    ttk.Label(frm, text="D&D Beyond login").grid(row=2, column=0, sticky="w")
    login_var = tk.StringVar(value="Signed in (session saved)" if clean_cookie(cfg.get("cobalt")) else "Not signed in")
    ttk.Label(frm, textvariable=login_var).grid(row=2, column=1, sticky="w")
    btns = ttk.Frame(frm); btns.grid(row=3, column=1, columnspan=2, sticky="w", pady=(6, 0))
    signin_btn = ttk.Button(btns, text="Sign in to D&D Beyond")
    signin_btn.pack(side="left")
    connect_btn = ttk.Button(btns, text="Save & connect")
    connect_btn.pack(side="left", padx=(8, 0))
    paste_btn = ttk.Button(btns, text="Paste cookie instead...")
    paste_btn.pack(side="left", padx=(8, 0))

    ttk.Label(frm, text="Relay code").grid(row=4, column=0, sticky="w", pady=(10, 0))
    code_var = tk.StringVar(value="(starts after connecting)")
    ttk.Entry(frm, textvariable=code_var, state="readonly").grid(row=4, column=1, sticky="ew", pady=(10, 0))
    def copy_code():
        if relay_code():
            root.clipboard_clear(); root.clipboard_append(relay_code())
            code_hint.set("Copied. Paste it in Owlbear: Beyond in Owlbear panel > gear icon > Relay code.")
    ttk.Button(frm, text="Copy", command=copy_code).grid(row=4, column=2, padx=(6, 0), pady=(10, 0))
    code_hint = tk.StringVar(value="Paste this code once per session in Owlbear (Beyond in Owlbear panel > gear icon). It changes every time the relay starts.")
    ttk.Label(frm, textvariable=code_hint, foreground="#777", wraplength=540).grid(row=5, column=0, columnspan=3, sticky="w")

    status_var = tk.StringVar(value="Not connected")
    status_lbl = ttk.Label(frm, textvariable=status_var, wraplength=540)
    status_lbl.grid(row=6, column=0, columnspan=3, sticky="w", pady=(10, 4))

    logbox = tk.Text(frm, height=12, state="disabled", wrap="word")
    logbox.grid(row=7, column=0, columnspan=3, sticky="nsew")
    frm.rowconfigure(7, weight=1)
    ttk.Label(frm, text="Settings stay on this computer (beyond-relay.json next to this program). The public address comes from a free Cloudflare quick tunnel; no account needed.",
              foreground="#777", wraplength=540).grid(row=8, column=0, columnspan=3, sticky="w", pady=(6, 0))

    def connect():
        cid, cookie = parse_campaign(campaign_var.get()), clean_cookie(cfg.get("cobalt"))
        if not cid:
            messagebox.showerror("Campaign link", f"Paste your campaign link, e.g. {DDB}/campaigns/1234567"); return
        if not cookie:
            messagebox.showinfo("Sign in", "Click 'Sign in to D&D Beyond' first."); return
        cfg.update({"campaignId": cid, "port": int(cfg.get("port") or DEFAULT_PORT)})
        save_config(cfg)
        relay.start(cfg)

    def got_cookie(cookie):
        cfg["cobalt"] = cookie
        save_config(cfg)
        login_var.set("Signed in (session saved)")
        if parse_campaign(campaign_var.get()):
            connect()
        else:
            status_var.set("Signed in. Now paste the campaign link and click Save & connect.")

    def sign_in():
        signin_btn.configure(state="disabled")
        status_var.set("A D&D Beyond sign-in window is open. Log in there; this window continues by itself.")
        status_lbl.configure(foreground="#333")
        try:
            LOGIN_RESULT.unlink()
        except FileNotFoundError:
            pass

        def wait():
            try:
                code = subprocess.run(login_command(), timeout=1000).returncode
            except Exception as e:
                code = -1; log(f"Sign-in window failed: {e!r}")
            cookie = ""
            try:
                cookie = clean_cookie(LOGIN_RESULT.read_text()); LOGIN_RESULT.unlink()
            except FileNotFoundError:
                pass
            EVENTS.put(("login_done", (code, cookie)))
        threading.Thread(target=wait, daemon=True).start()

    def paste_cookie():
        v = simpledialog.askstring("Session cookie", COOKIE_HELP + "\n\nCobaltSession value:", show="*", parent=root)
        c = clean_cookie(v)
        if c:
            got_cookie(c)
        elif v is not None:
            messagebox.showerror("Session cookie", "That does not look like the cookie value.")

    signin_btn.configure(command=sign_in)
    connect_btn.configure(command=connect)
    paste_btn.configure(command=paste_cookie)

    def pump():
        try:
            while True:
                kind, payload = EVENTS.get_nowait()
                if kind == "status":
                    text, ok = payload
                    status_var.set(text)
                    status_lbl.configure(foreground="#2a9d4a" if ok else "#c0392b" if ok is False else "#333")
                elif kind == "code":
                    code_var.set(payload or "(opening a public address...)")
                    if payload:
                        root.clipboard_clear(); root.clipboard_append(payload)
                        code_hint.set("New code, already copied. Paste it in Owlbear: Beyond in Owlbear panel > gear icon > Relay code.")
                elif kind == "signin_needed":
                    login_var.set("Session expired - sign in again")
                elif kind == "login_done":
                    code, cookie = payload
                    signin_btn.configure(state="normal")
                    if cookie:
                        got_cookie(cookie)
                    elif code == 2:
                        status_var.set("No embedded browser available on this system. Use 'Paste cookie instead...'.")
                    else:
                        status_var.set("Sign-in window closed without a login. Try again, or use 'Paste cookie instead...'.")
                else:
                    logbox.configure(state="normal")
                    logbox.insert("end", f"[{datetime.now():%H:%M:%S}] {payload}\n")
                    logbox.see("end")
                    logbox.configure(state="disabled")
        except queue.Empty:
            pass
        root.after(200, pump)

    pump()
    if cfg.get("campaignId") and clean_cookie(cfg.get("cobalt")):
        relay.start(cfg)  # settings known from last time: connect right away
    root.protocol("WM_DELETE_WINDOW", lambda: (relay.stop(), root.destroy()))
    root.mainloop()


# ---------------------------------------------------------------- terminal fallback
def run_console():
    cfg = load_config()
    if not cfg.get("campaignId") or not clean_cookie(cfg.get("cobalt")):
        print("=== Beyond Relay setup ===")
        cid = parse_campaign(input("Campaign link: "))
        print(COOKIE_HELP)
        cookie = clean_cookie(input("CobaltSession value: "))
        if not cid or not cookie:
            print("Invalid input."); return 1
        cfg.update({"campaignId": cid, "cobalt": cookie, "port": int(cfg.get("port") or DEFAULT_PORT)})
        save_config(cfg)

    async def both():
        jobs = [relay_main(cfg)]
        if not TUNNEL_OFF:
            jobs.append(run_tunnel(int(cfg.get("port") or DEFAULT_PORT)))
        async def show_code():
            last = ""
            while True:
                await asyncio.sleep(1)
                if relay_code() and relay_code() != last:
                    last = relay_code(); print(f"\n  RELAY CODE (paste in Owlbear): {last}\n", flush=True)
        jobs.append(show_code())
        await asyncio.gather(*jobs)
    try:
        asyncio.run(both())
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        stop_tunnel()
    return 0


if __name__ == "__main__":
    if "--login" in sys.argv:
        sys.exit(run_login())
    if "--console" in sys.argv:
        sys.exit(run_console())
    try:
        run_gui()
    except ImportError:
        print("No window toolkit available (tkinter missing); falling back to the terminal.")
        sys.exit(run_console())
