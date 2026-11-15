# Melting Pot

**Tactical combat AI for the [Crucible](https://foundryvtt.com/packages/crucible) game system on Foundry VTT v14.**

Opt in *any* combatant — hostile, neutral, or friendly, NPC or PC — and Melting Pot runs their turns directly from the GM client: movement, target selection, attacks, spells, Action Points, morale, reactions, and combat-end detection. The rest of the table plays normally.

![Foundry VTT v14](https://img.shields.io/badge/Foundry%20VTT-14.366%2B%20(14.370)-orange?style=flat-square)
![Crucible](https://img.shields.io/badge/System-Crucible%200.10.2--0.11.3-blue?style=flat-square)
![Version](https://img.shields.io/badge/Module-v0.18.2-informational?style=flat-square)
![Tests](https://img.shields.io/badge/Tests-264%20passing-brightgreen?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square)

---

## Highlights

- **Full-turn tactical AI** — Evaluates battlefield snapshots step by step while Action Points remain, re-planning after each action or move.
- **Auto-inferred archetypes** — Classifies combatants as **Brute**, **Skirmisher**, **Artillery**, or **Guardian** from their equipped weapons and spells (with confidence scores & reasoning), overridable per actor.
- **Smart pathing & spacing** — Routes around walls, blocking tokens, and persistent AOE/hazard regions via BFS, handles odd- and mixed-width tokens on microgrids, and navigates multi-level scenes, stairs, cliffs, and flight.
- **Stealth & perception** — Hunts hidden foes using a 3-round last-known-position memory, shares sightings based on passive Awareness, and reveals non-concealed tokens (`token.hidden` & `combatant.hidden`) when they move or act.
- **GM-first safety** — Configurable **Lethal-blow guard**, **Combat-end tracking**, **Undo AI block**, **Focus fire**, and **Auto-advance** controls keep you in charge at all times.

---

## Quick Start

1. Open the **Token Controls** toolbar on the left and click the **Melting Pot** (`🤖`) button *(GM only)*.
2. Toggle **Enable automation** on.
3. Opt in combatants individually, or use the bulk buttons (**Automate All** / **Hostiles Only** / **Disable All**).
4. Start combat — opted-in combatants run automatically on their turns while active player-owned tokens are left untouched.

Per-combatant settings (**Automate**, **Profile**, **Nerve**, **Aggro**, **Fearless**) are also available on every actor sheet under the **Melting Pot** tab.

---

## AI Behavior

| Capability | How it works |
|---|---|
| **Targeting & Memory** | Scores targets using distance, edge-to-edge reach, wounded-finishing bonuses, flanking, grudges (who damaged whom), target persistence, and ally spread penalties. |
| **Support & AOE** | Casts heals on wounded allies/self, raises self-buffs when hurt or engaged, and holds region AOE spells until multiple enemies cluster in range. |
| **Morale** | Tracks nerve per combatant; taking damage, losing allies, or being outnumbered erodes morale. **Wavering** combatants hold ground; **Routing** combatants flee. |
| **Verticality & Terrain** | Respects line-of-sight walls, 3D attack reach, scene level transitions (stairs/elevators), flying descent, and cliff/climbable surface checks. |
| **Conditions & Reactions** | Prone combatants stand up before fighting; exposed combatants hold their position instead of charging blindly; triggers reactive strikes on retreating foes. |

---

## GM Controls & Settings

### Panel Controls

| Control | Options / Behavior |
|---|---|
| **Bulk Opt-In** | **Automate All**, **Hostiles Only**, **Disable All** |
| **Lethal Blow Guard** | **All targets** · **Friendlies only** · **Hostiles only** · **Off** — holds killing blows unconfirmed in chat and pauses for GM review |
| **Combat End** | **Notify & pause** · **Auto-end combat** · **Off** — detects when all friendly or all hostile combatants in an encounter are defeated/incapacitated |
| **Hidden-Target Pursuit** | Hunt last-known positions of hidden enemies and use `Search` upon arrival |
| **AI Focus** | Target one token and click **Focus My Target** so all automated combatants prioritize it until downed or cleared |
| **Undo AI Block** | Roll back combatant positions and resource pools to before the AI acted |

### Keybindings

Configure under **Settings → Keybindings** *(all unbound by default)*:

- **Toggle Automation** — Flip the global master switch
- **Force-Automate Current Turn** — Play the active combatant's turn immediately (even if not opted in)
- **AI Focus Target** — Focus the currently targeted token, or clear focus when nothing is targeted
- **Undo AI Block** — Restore combatants to their pre-automation state

---

## Architecture & Macro API

```text
Foundry Combat Hooks ──▶ engine.js (serialized queue, duplicate locks, turn timeout)
                             │
                             ▼
                       perception.js ──▶ decision.js ──▶ executor.js / movement.js
                       (Crucible         (archetypes,     (CrucibleAction confirm,
                        disposition)      morale, focus)   v14 TokenDocument#move BFS)
```

- **System isolation**: All Crucible-specific API calls live in [`scripts/compat.js`](scripts/compat.js).
- **Custom hook**: Fires `Hooks.callAll("meltingPotCombatEnd", combat, status)` when combat end is detected.
- **Observability**: Keeps a rolling 200-turn decision trace with JSONL export (`trace`), optional debug console logging, speech bubbles, and a post-combat debrief whisper.

### Macro API (`game.modules.get("melting-pot").api`)

```js
const mp = game.modules.get("melting-pot").api;

mp.openPanel();                  // Open the control panel
mp.setAutomationActive(true);    // Toggle master switch
mp.automateHostiles();           // Opt in all hostile combatants
mp.forceAutomateTurn();          // Play current combatant's turn now
mp.setFocus(tokenId);            // Focus fire a token (or mp.clearFocus())
mp.evaluateCombatEnd();          // Check current encounter end status
mp.undoBlock();                  // Restore pre-AI state
```

---

## Known Limitations

- **Grid type**: Automated movement requires a square grid; hex and gridless scenes fight in place.
- **Hidden pursuit**: Tracks last-known positions for up to 3 rounds on the same scene level; detection modes (blindsight, thermal, etc.) are not differentiated.
- **Undo scope**: Restores token positions and resource pools; chat messages and ActiveEffects created during undone turns remain.

---

## Development

```bash
npm test
```

Runs the zero-dependency Node test suite (**264 tests across 88 suites**) covering perception, decision logic, targeting, movement/BFS collision, morale, memory, verticality, and combat-end tracking.

---

## License

[MIT](LICENSE)
