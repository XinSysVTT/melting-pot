# Melting Pot — Roadmap

Goal: reach feature parity with the reference 5e "AI co-DM" module (`5e-npc-combat-automation`, ~22.5k lines), mapped onto Crucible's rules instead of copied. This document states what exists today, what the reference module does, and the milestone plan.

## What Melting Pot does today (v0.10.x, ~2.9k lines)

- **Turn engine** — combat hook triggers (`combatStart`/`combatRound`/`combatTurnChange`) serialized through one promise chain; duplicate-turn locks; per-turn hard timeout; optional auto-pause on error; pacing delay between actions plus walk-time pause after movement.
- **Opt-in model** — world master switch + per-actor `flags.melting-pot.auto`; skips combatants while an owning player is actively connected; GM-client only.
- **Perception** — allegiance from Crucible's own disposition rules; distances (scene grid aware); health fractions incl. reserve-resource actors (heroes / Important adversaries); incapacitation & death.
- **Decision loop** — spends Action Points step by step: builds an attack pool from the prepared action registry **plus** composed spell actions (`spell.<rune>.<gesture>.<inflection>`), filters by affordability / range-fit / per-turn rejections, prefers melee in engagement and ranged at distance, breaks cost ties toward bigger hits, defends as filler.
- **Behavior profiles** — brute / skirmisher / artillery / guardian; auto-inference from equipped ranged weapons **and** attack spells, with **confidence + reasons** surfaced in the panel; per-actor override flag. Artillery holds ~70% of its longest attack reach and kites once per turn when an enemy closes inside half that distance.
- **Movement** — per-turn stride budget (6 strides × actor stride), v14 pathfinding `TokenDocument#move`, engagement-aware goal cells, **spacing** (cells adjacent to other creatures count as occupied — no stacking), artillery standoff + retreat, BFS approach that hops around blockers **and walls** (every path edge is collision-checked via `Token#checkCollision` type "move"; a walled-off goal falls back to the closest reachable cell), walk-time pacing, and tokens facing their direction of travel (core's own rotation rule, applied before each move).
- **Morale & engagement** — reactive strikes when a hostile disengages, flanking-aware target selection, `escape` before retreats; per-combatant nerve 0–100 (waver → defensive posture, rout → flee), fearless + starting-nerve overrides.
- **Conditions** — prone combatants stand up through movement before fighting (physical moves apply the system's stand-up rule); exposed combatants hold their ground instead of pressing in.
- **Personality** — damage-aware attack ranking and a per-actor 0–100 aggression dial scaling finish-hunger, chase distance, and defend bias.
- **Safety** — "action spent no AP → abort turn" guard; per-turn timeout; lethal-blow guard with reserve-pool death semantics; turn snapshot + undo; GM-only.
- **Cinematics & observability** — speech-bubble combat lines with anti-spam, turn announcements, post-combat debrief whisper; public API (`setAutomationActive`, `forceAutomateTurn`, `undoBlock`, `trace.{summary,last,download}`).
- **Execution** — `actor.useAction(id, {dialog: false})` with `usage.forcedTargets` injection; confirms the action's chat message (Crucible applies costs on confirmation); rejection-aware (e.g. "requires 2 free hands" → try next best).
- **Safety** — "action spent no AP → abort turn" guard; timeout; GM-only.
- **UI** — robot button on token controls → GM panel (master switch, debug, per-actor opt-in, profile override); the same per-actor controls also live on a "Melting Pot" tab injected into each actor sheet.
- **Architecture** — all Crucible API access isolated in `scripts/compat.js` (system is pre-1.0); console debug trace.

## Reference module (5e) vs Melting Pot

Legend: ✅ done · 🟡 partial/simpler · ❌ missing · ➖ does not apply to Crucible

| 5e module feature | Status | Crucible-native plan |
|---|---|---|
| Automated turns: move / target / attack / cast | ✅ | — |
| Action economy (multiattack, bonus actions) | 🟡 | No multiattack in Crucible — repeated strikes while AP remain (works); talent-combo sequences later |
| Reactions / opportunity attacks | ❌ | M1: `reactiveStrike` when a hostile leaves engagement |
| Legendary / lair actions | ➖ | M8: Important-adversary bosses (heroism, reserve pools, extra action ranks) |
| Morale & retreats | ❌ | M2: 0–100 morale, event-driven; withdraw / flee / surrender |
| Condition-driven behavior (frightened, restrained…) | ❌ | M4: map Crucible statuses (stunned, staggered, prone, exposed, enraged…) |
| Spell AI (slots, friendly-fire, AOE minimums) | 🟡 | M3: focus conservation, friendly-fire avoidance, healing/buff/self spells, summons |
| Movement: dash, doors, terrain, elevation, flanking | 🟡 | M1: flanking positions; M5: doors, difficult terrain (pathfinding costs), elevation |
| Cover-aware pathing | ❌ | M5 (only if Crucible rules express cover) |
| Target persistence / grudge memory / damage ledger | ❌ | M5: per-combat flags |
| Shared target memory / AOE threat memory | ❌ | M5 |
| Snapshot & undo NPC block | ❌ | M6 |
| Lethal-blow confirmation | ❌ | M6: whisper + pause before a killing blow |
| Per-turn action caps / enable-by-default | 🟡 | M6: settings |
| Per-NPC sheet tab (archetype, priorities, morale, spell overrides) | ✅ | 0.12.0: "Melting Pot" tab on actor sheets — opt-in, profile (+ inference line), nerve, fearless, aggression. Richer per-actor data waits for system content. |
| Combat dialogue (speech bubbles, anti-spam, languages) | ❌ | M7 (world has `mouse-speech-bubble` installed) |
| Debrief / damage MVP / turn spotlight | ❌ | M7 |
| Public API + AI trace (ring buffer, export) | 🟡 | M7: `game.modules.get("melting-pot").api`, trace buffer + `.jsonl` export |
| Keybindings (toggle, force-automate, open config) | ❌ | M6 |
| Archetype inference with confidence + "why" | ✅ | Confidence + reasoning shipped in 0.10.0 (equipment signals). Item-based taxonomy inference waits for system content. |

## Milestones

### M1 — Engagement play (reactions, flanking, disengage) ✅ shipped in 0.2.x
- ✅ Hook token movement: when a hostile leaves an automated actor's engagement, spend its Reaction on `reactiveStrike` (roll via the same action pipeline). Positions tracked from update deltas with turn-boundary baseline seeding.
- ✅ Flanking-aware target selection: prefer enemies whose Flanked stage would rise (`token.getFlankingAgainst`), penalize enemies allies already engage.
- ✅ Use `escape` before kiting/retreating so leaving engagement does not provoke strikes.

### M2 — Morale & retreats ✅ shipped in 0.3.0 *(closes the "nobody flees" gap)*
- ✅ Per-combatant morale 0–100 persisted in actor flags keyed to the combat id; events: damage taken (scaled by fraction of pool lost), ally death, local outnumbering, quiet-round recovery.
- ✅ Thresholds with hysteresis: waver → defensive posture (refuses to advance); rout → escape + flee away from the nearest threat, refuses to attack; rallying requires real recovery.
- ✅ Starting-morale override + morale immunity per actor (`melting-pot.morale`, `melting-pot.moraleImmune`); world toggle in settings.

### M3 — Spell & support AI v2 ✅ shipped in 0.3.1
- ✅ Spell actions constructed with the spell's own action data (fromId under-configures); kinds classified via `damage.restoration` / target type (`mpKind`).
- ✅ Support phase before offense: heal the most wounded ally/self below 60% with a restoration spell; self-buffs when hurt or engaged, once per combat (engine memory).
- ✅ AOE discipline: region spells (cone/fan/pulse/aura/blast/ray) require a 2+ enemy cluster before casting.
- ⏳ Summon spells: classified (`summon`), execution pending live verification.

### M4 — Condition & status behaviors ✅ resolved in 0.8.0 (mostly system-native)
- ✅ Covered natively by Crucible and already effective through the AI pipeline: stunned/staggered change Action Point costs (`_prepare`), incapacitated/unconscious actors are skipped by the engine, `limitless` zeroes costs, focus blocks reject casting, enraged drops parry (system-side defense math).
- ✅ Morale (M2) covers the behavioral side of fear — routing/wavering replaces a naive "frightened" mapping.
- ✅ Prone and exposed behaviors shipped in 0.11.0: a prone combatant stands up through movement before attacking through the prone bane — the AI's physical moves apply the system's own stand-up rule (status-only effects deleted, multi-status effects filtered); an exposed combatant holds its ground instead of pressing in, while attacking in range and kiting when crowded still apply.

### M5 — Memory & tactics ✅ shipped in 0.4.0
- ✅ Damage ledger with attacker attribution (from recent Crucible action messages) → grudge-weighted targeting.
- ✅ Target persistence: last turn's target gets a stability bonus (no flip-flopping).
- ✅ Shared target memory: per-round record of allied target choices, penalizing dog-piling.
- ⏳ Last-known-position for hidden targets (needs detection queries) and AOE threat-zone avoidance (regions lack actor attribution in 0.10.2) — deferred until the system exposes more.

### M6 — Safety, configuration & UX ✅ shipped in 0.5.0
- ✅ Snapshot before the first automated turn of a combat + Undo (panel button and keybinding) — restores positions and resource pools.
- ✅ Lethal-blow confirmation: attacks that would drop a (non-reserve) target to 0 health are left unconfirmed for the GM, with a whisper and auto-pause.
- ✅ Settings: actions-per-turn cap.
- ✅ Keybindings: toggle automation, force-automate current turn, undo AI block.
- ✅ Per-actor config via the panel: archetype override, nerve (starting morale) override, fearless flag, automate toggle.
- ✅ Per-actor sheet tab (0.12.0): the same automation controls injected as a "Melting Pot" tab into Crucible's actor sheets (GM only, adversary + hero). Pure DOM injection riding ApplicationV2's native tab system — no sheet classes patched; change events are stopped short of Crucible's form submit and written through the config setters. The inference suggestion line appears here too.
- ⏳ Multi-step action sequences — deferred (single actions per AP work; combos need deeper Crucible action-pipeline work).

### M7 — Cinematic & observability ✅ shipped in 0.6.0
- ✅ Combat dialogue: contextual lines as core Foundry speech bubbles (engage/hurt/kill/rout/waver/defend/heal) with a frequency setting and per-turn anti-spam.
- ✅ Post-combat debrief: GM whisper with damage MVP, downs at combat end, round count.
- ✅ Public API: `game.modules.get("melting-pot").api` — `setAutomationActive`, `isAutomationActive`, `forceAutomateTurn`, `undoBlock`, `openPanel`, `trace.{summary,last,download}` (200-turn ring buffer, .jsonl export).
- ✅ Archetype inference with confidence + "why this profile": inference collects its equipment signals (ranged spells, ranged weapons by name and range, melee-only, unarmed, mixed loadout) into a 0–1 confidence with a display band, shown on every "auto" row of the panel and emitted in the debug trace (0.10.0). The deeper item-based taxonomy inference stays deferred — Crucible 0.10.2 ships no taxonomy/archetype items to read.

### M8 — Bosses, groups & summons ✅ shipped in 0.7.0 (with deferrals)
- ✅ Boss behavior: elite/boss ranks and Important adversaries prefer Heroism-fueled actions; reserve-pool actors (heroes, Important) lose nerve from wounds instead of stamina health.
- ✅ Group actors: safely skipped by automation and perception (no crashes; member-level automation deferred until the system's group-combatant workflow is clearer).
- ⏳ Summons: the classified `summon` path is dormant — Crucible 0.10.2 ships no iconic summon spells to test with. Will light up when system content exists.

### M9 — Verticality ✅ shipped in 0.14.0
- ✅ Level perception: every combatant carries its elevation and level id; targets are tagged same-level / cross-level with a vertical delta in feet.
- ✅ Attack rules: melee never crosses levels; ranged fires in 3D (the vertical delta counts against range). Targeting penalizes cross-level enemies so reachable foes are preferred when any exist.
- ✅ Seek transitions: when the chosen target lives on another level and nothing in the pool can reach it, the AI walks to the nearest `changeLevel` region serving the target's level and changes level directly — the same document move the region behavior applies after its confirmation dialog, minus the dialog, so automation never stalls on a prompt. The decision loop then refreshes on the new level. With no serving transition it defends instead of grinding the wall.
- ✅ Elevation engagement (0.16.0): approach moves travel vertically toward the target's elevation (fly/climb by direction), with the movement workflow clamping every hop to the creature's own stride and the terrain surfaces — a hovering drake descends to fight, a ground hunter climbs toward an elevated foe, each at its legitimate speed. Vertical displacement counts against the stride budget like planar feet.
- ⏳ High-ground preference and ledge-drop tactics — deferred.

### M10 — GM focus fire ✅ shipped in 0.15.0
- ✅ The GM targets one token and presses the Focus hotkey or panel button: every automated combatant makes it their priority target across rounds — overriding score and even disposition (neutrals and bystanders included) — until cleared.
- ✅ Physical rules still apply to a focused target: LOS, levels, and reach gate the attacks; "as needed" means the AI paths to it (stairs included) rather than shooting through walls.
- ✅ Cleared via the same controls, automatically when the target goes down, or with the combat itself. Public API: setFocus(tokenId)/clearFocus().

## Review fixes (0.8.x)

An external code review (post-0.8.0) found and this release fixed: a ReferenceError in the turn loop ('getMemory(combat)' referencing an out-of-scope binding — regressed in the 0.8.0 refactor and missed because engine.js has no unit coverage), a NaN morale path that persisted corrupted flags, duplicate setting registration, a destructive shared attribution baseline that starved grudge/debrief tracking, the lethal-blow guard checking the attack roll instead of the resolved damage record, token x/y treated as center when it is the top-left corner (verified live), and several smaller items. The attribution pipeline is now a single dispatcher with registered consumers.

## Testing & development

- `npm test` runs 130 unit tests (Node's built-in runner, no dependencies) over the decision pipeline, target scoring, morale transitions, memory, compat classification, movement planning, profile inference, and condition behaviors — via `tests/helpers/mock.mjs`, a Foundry-globals mock. (0.11.0 switched the runner to a directory glob: the archetypes, approach, and damage-rank files had been silently excluded by the explicit file list.)
- The suite is the regression net for tuning changes and refactors; the BehaviorContext refactor (0.8.0) was performed under it.
- Known untested paths: executor message confirmation (integration-level), reaction watcher timing, snapshot restore against a live scene, and the sheet-tab DOM injection (needs a live Crucible sheet). These are covered by manual browser testing instead.

## Architectural notes

- `decision.js` will be refactored toward the reference's pattern: one `BehaviorContext` built per turn (perception + memory + conditions), then pure scoring functions — keeps decision logic testable as features stack.
- `settings.js` will outgrow the simple panel → tabbed config application (like the reference) around M6.
- Everything Crucible-touching stays in `compat.js`; the system is pre-1.0.
