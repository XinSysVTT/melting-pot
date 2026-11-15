# Melting Pot

**A combat AI for the [Crucible](https://foundryvtt.com/packages/crucible) game system on Foundry Virtual Tabletop (v14).**

Opt in *any* combatant — hostile, neutral, or friendly, NPC or PC — and Melting Pot plays their turns from the GM client: movement, target selection, attacks, spells, Action Points, morale, and manners. The rest of the table plays as normal.

| | |
|---|---|
| **Module** | `melting-pot` v0.18.2 |
| **Foundry VTT** | 14.366+ (verified on 14.368–14.370) |
| **Game system** | Crucible 0.10.2+ (verified through 0.11.3) |
| **License** | [MIT](LICENSE) |

---

## What it does

**Plays whole turns.** Opted-in combatants position themselves, pick targets, attack, cast spells (heals, buffs, and disciplined AOE that waits for a crowd), manage Action Points, and defend when there is nothing better to do.

**Fights like a creature, not a stat block:**

- **Behavior profiles** — Brute, Skirmisher, Artillery, or Guardian, inferred from equipment with a confidence score and its reasons, overridable per actor.
- **Grudges & persistence** — remembers who hurt it, keeps its target, and spreads the party out instead of dog-piling.
- **Hunts the unseen** — remembers where a hidden enemy was last seen, walks the memory down, and searches the spot; aware enough combatants act on allies' sightings, and the trail goes cold after a few rounds. Hidden tokens without active concealment (`invisible`, `sneak`, or `subtle` `hide`) reveal both token and combatant state when they move or act.
- **Stays out of the fire** — paths around persistent spell zones and hazard regions, and won't end a move standing in them while any safe cell exists.
- **Morale** — nerve erodes under fire, from dead allies, and when outnumbered. Wavering combatants hold the line; routed ones run.
- **Reactions** — strikes enemies who turn their back; restrained combatants try to break free (superseded 0.18.2: escape is restraint-only, and physical moves bypass the Move action so retreats never provoke anyway).
- **Line of sight & reach** — no shooting into houses, no swinging at flyers 50 feet up. Reach is measured edge-to-edge, and vertical distance counts.
- **Elevation & levels** — takes stairs and elevators to reach targets on other scene levels, and flyers descend to fight while hunters climb. Each hop is clamped to what the creature's stride and the terrain actually allow (including cliff/surface checks).
- **Condition aware** — prone combatants stand before fighting, exposed ones hold their ground, and Crucible's own statuses (stunned, staggered, enraged, …) flow straight through its Action Point math.

**Keeps the GM in command:**

- 🎯 **Focus fire** — target one token, press the hotkey, and every automated combatant makes it their priority until you say otherwise.
- **Bulk controls** — one-click **Automate All**, **Hostiles Only**, and **Disable All** buttons in the panel (and on `module.api`).
- **Lethal-blow guard** — configurable per target disposition (**All targets**, **Friendlies only**, **Hostiles only**, or **Off**): strikes that would drop a guarded target to 0 health are left unconfirmed, whispered about, and pause the game for your call.
- **Combat-end tracking** — detects when all friendly or all hostile combatants in an encounter are defeated/incapacitated, with **Notify & pause**, **Auto-end combat**, or **Off** modes (and fires the `meltingPotCombatEnd` hook).
- **Undo AI block** — one key restores every combatant to their pre-automation state.
- **Cinematics** — speech bubbles, intent announcements, and a post-combat debrief (damage MVP, downs, rounds).
- **Observability** — a 200-turn trace with JSONL export, plus debug logging.

## Quick start

1. Click the 🤖 **robot button** on the token controls (GM only).
2. Flip the master switch on and tick **Automate** on anyone the AI should play (or use **Automate All** / **Hostiles Only**).
3. Start combat. They act on their own turns — you keep the rest of the table.

Per-actor settings (automation, profile, nerve, fearless, aggression) are also on each actor's sheet under the **Melting Pot** tab.

### Keybindings

| Action | What it does |
|---|---|
| Toggle Automation | Flip the world-wide master switch |
| Force-Automate Current Turn | Play the current combatant's turn now, opted in or not |
| AI Focus Target | With one token targeted: all AI prioritize it. With none: clear the focus |
| Undo AI Block | Roll every combatant back to before the AI acted |

All four are unbound by default — set them under **Settings → Keybindings**.

### Commanding the AI

- **Aggression dial** (0–100 per actor): 0 is a cautious defender, 100 a relentless chaser.
- **Nerve override & Fearless**: starting morale and immunity to routing, for mindless undead and loyal guardians.
- **Focus fire**: designation lives on the encounter, clears automatically when the target drops, and can also be driven from macros via `game.modules.get("melting-pot").api.setFocus(tokenId)` / `clearFocus()`.

## How it works

```
combat hooks ──► engine (serialized boundary chain, locks, hard timeout)
                   │
                   ▼
              perception ──► decision ──► executor / movement
              (disposition via the system's own rules,
               actions scored from CrucibleAction cost / range / usage)
```

- **Allegiance** comes from `CrucibleActor.getDispositionTowards` — the same rules the system plays by.
- **Actions** are read from the actor's prepared `CrucibleAction` registry, filtered by affordability and reach. Costs apply only on chat-message confirmation, so the executor confirms each message it creates.
- **Movement** repositions tokens physically through v14 `TokenDocument#move` pathfinding, budgeted at six strides per turn, wall- and token-collision-aware, with footprint spacing (including odd/mixed-width tokens on microgrids) so creatures never stack or walk through each other.
- **Isolation**: every Crucible API call lives in [`scripts/compat.js`](scripts/compat.js) — the system is pre-1.0 and its APIs will move.

The engine never acts while the game is paused, only runs on the GM client, and never touches a combatant an active player owns.

## Known limitations

- A hidden enemy is hunted through its last-known position (a 3-round memory) — the AI never reads the token's live position. Sightings on other scene levels are not chased yet, and detection modes (thermal, echolocation, blindsight) are not differentiated.
- Automated movement requires a square grid; hex and gridless scenes fight in place.
- Undo restores positions and resource pools — effects and chat narration from the undone actions remain.

## Roadmap

All planned milestones (M1–M10: engagement, morale, spells, conditions, memory, safety, cinematics, bosses, verticality, focus fire) have shipped. A competitive audit against the reference 5e automation module, re-tested against Crucible 0.10.2's actual APIs, sets the next program in [ROADMAP.md](ROADMAP.md): M11–M20 — with M11 (wiring integrity: the damage-attribution pipeline had silently never been hooked up) shipped in 0.16.3, M12 (hidden-target pursuit through last-known positions) in 0.17.0, and M13 (AOE threat memory: pathing around persistent spell zones and hazards) in 0.18.0. The 0.18.2 round fixed six defects found by a live end-to-end run (rout stalls, guardian passivity, phantom movement accounting, ghost targets, round:null trace rows, and flying-target dead-ends — see [ROADMAP.md](ROADMAP.md) "Live-run fixes"). Next up: summons, taxonomy-driven archetype inference, group automation.

## Development

`npm test` runs the unit suite (Node's built-in test runner, zero dependencies — 264 tests across 88 suites) over the decision pipeline, targeting, morale, memory, movement planning, combat-end tracking, and profile inference. Reference material kept locally for development is git-ignored: `crucible-master/` (system source) and `FoundryVTT-Node-14.368/` (Foundry build).

## License

[MIT](LICENSE)
