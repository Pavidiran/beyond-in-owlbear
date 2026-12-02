# Readers

A reader is a small add-on that teaches the panel one monster file format. The panel itself knows no
format: it hands a reader the files of a source and gets a search list and stat blocks back.

- One file per format in this folder, listed in `index.json` (`id`, `name`, `file`, `sources`).
- A reader and its sources are one unit: `sources` is the list of `{ name, address }` the reader is made
  for. The panel's gear settings show each of them with a switch; nobody types an address.
- `5etools.js` is the worked example.
- A reader runs in its own browser worker (`box.js`), apart from the panel: it cannot reach the panel's
  page, Owlbear, Beyond Relay or the browser's storage. It never fetches anything itself; it asks for
  files and the panel fetches them, only from inside the source's address.
- Everything a reader returns is checked by the panel (`sources.js`): wrong types are dropped, texts are
  cut to size, and only dice Beyond Relay can roll become buttons.

## What a reader exports

```js
export default {
  id: "my-format",            // the same id as in index.json
  name: "My format",

  // Called once per source. Returns the list the monster search runs over.
  async load(files) {
    // files.address      the source's address from index.json (a folder or a single file)
    // files.json(path)   the content of a file; path is relative to the address, "" is the address itself
    return [{ id, name, book, cr, hp, ac, init }];   // or { id, name, error } for a monster without stat block
  },

  // Called when the DM opens a monster: the common stat block (below).
  async get(id) { return { ... }; },
};
```

## The common stat block

```js
{
  name: "Kobold Warrior", book: "XMM", cr: "1/8",
  ac: 14, acNote: "", hp: 7, hd: "3d6 - 3", speed: "30 ft", init: 2, pp: 8, senses: "Darkvision 60 ft.",
  abilities: [ { score: 7, save: -2, prof: false }, ... ],        // six, in the order STR DEX CON INT WIS CHA
  skills: [ { name: "Stealth", bonus: 4 } ],
  groups: [ { title: "Actions", items: [ {
    name: "Dagger", recharge: null,                                // recharge: 5 means "Recharge 5-6"
    parts: [ "Melee or Ranged Attack Roll: ", { hit: 4 }, ", reach 5 ft. Hit: 4 (", { dice: "1d4+2", dmg: "piercing" }, ") Piercing damage." ],
  } ] } ],
}
```

`parts` is the text of an entry in reading order: plain text, `{ hit: n }` for an attack bonus (rolled as
1d20 + n) and `{ dice: "2d6+3", dmg: "fire" }` for dice. Dice must be one kind of die with an optional
fixed number; anything else belongs in the text.
