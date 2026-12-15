# Guest players

A guest is a player at the table whose character sheet is **not** on D&D Beyond. D&D Beyond stays the game's
engine; a guest module only brings that player's finished rolls in, so they show up in the roll log like
everyone else's. The player installs nothing.

Each module in this folder speaks to one other site and translates what that site sends into one plain
shape. Nothing outside the module knows which site a roll came from.

| File | What it is |
|---|---|
| `index.json` | The modules the extension offers: `id`, `name`, `file`, `site`, `how` (one line for the DM) |
| `play5e.js`, `play5e-words.js` | Module for sheets on play5e.net |
| `test.html` | Bare test page for a module, outside Owlbear (not part of the extension) |

The DM switches a module on in the room settings (gear icon). It runs in the DM's browser, in the
extension's background page, for as long as the room is open (`guests.js` one folder up starts it).

## What a module is

A JavaScript module with one export:

```js
export function create({ onState, onRoll, onEvent, log }) {
  return { start(tableName), end() };
}
```

- `start(tableName)` opens the connection the other site needs (and picks up one that is still running).
- `end()` closes it for good.
- `onState(state)` is called whenever something the DM should see changes:

  ```js
  { state: "idle" | "starting" | "open",
    code: "U2WD-RQ6H" | null,      // what the player has to enter on the other site, if anything
    link: "https://…" | null,      // a link that does the same with one click
    players: [{ id, name, player,  // connected right now: the site's id of the character, its name, the player's name
                cls,               // class and level as text, e.g. "Fighter 1"
                hp, temp, max,     // hit points as the site reports them; null while a value is not known
                conditions,        // names, e.g. ["Prone", "Exhaustion 2"]
                insp,              // inspiration: true / false
                ds }],             // death saves: [successes, failures]
    note: "", error: "" }
  ```

- `onRoll(roll)` is called once for every finished roll:

  ```js
  { source: "play5e",             // the module's id
    id: "9QzMPzsUAAFE",           // the other site's own id of this roll (used to drop repeats)
    time: "2026-12-15T12:42:07.613Z",
    char: "f8bd7f8b-…",           // the site's id of the character (the same as players[].id)
    name: "Testo",                // character
    player: "Tester",
    kind: "check" | "save" | "attack" | "damage" | "heal" | "initiative" | "roll",
    what: "Battleaxe",            // the ability, skill, weapon, spell or feature rolled
    dice: [{ sides: 20, value: 16 }, { sides: 20, value: 9, dropped: true }],
    modifier: 5,
    total: 21,                    // the result the player saw
    mode: "advantage" | "disadvantage" | null,
    crit: false,                  // damage rolled as a critical hit
    damage: "slashing" | null,    // damage type, when the site says it
    text: "Battleaxe attack" }    // the roll as the other site worded it
  ```

  `guests.js` checks every roll against this shape and drops what does not fit, so a module can't put
  anything else into the room.
- `onEvent(event)` is optional: anything else the site reports (`{ source, name, player, kind, time, payload }`).
  Nothing uses it yet.

## What happens to the players

While a module is on, its connected players are written into the room (`guest-party`, next to the party read
from D&D Beyond), so everyone sees them in the Party tab like the other characters, with the site's name
beside the class. Shown is only what the site reports; a value it does not report stays empty. A guest's id in the room is
`guest:<module>:<character id>`; the DM's hit point buttons are not shown for guests, because nothing can be
written back to the other site. An initiative roll puts the guest into the battle tracker as a player
character, the same way a D&D Beyond character joins.

## What happens to a roll

`bg.js` (the DM's background page) shows it in the Owlbear roll log at once and, when Beyond Relay 0.12.0 or
newer is connected, sends it to the relay as one message, which puts it into D&D Beyond's game log:

```js
{ type: "post-roll", rollId, name, action, rollType, rollKind, dice: [{ sides, value }], modifier, hidden }
```

`rollType` and `rollKind` are D&D Beyond's own words (`check`, `save`, `to hit`, `damage`, `heal`, `roll`;
`""` or `critical hit`). The relay knows nothing about guests or other sites: any part of the extension can
use this message for a roll that was already made.
