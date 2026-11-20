# Melting Pot — Roadmap

Goal: reach feature parity with the reference 5e "AI co-DM" module (`5e-npc-combat-automation` v1.0.0, ~25.1k lines), mapped onto Crucible's rules instead of copied. This document states what exists today, what the reference module does, and the milestone plan.

## What Melting Pot does today (0.19.0)

- **Turn engine** — combat hook triggers (`combatStart`/`combatRound`/`combatTurnChange`) serialized through one promise chain; duplicate-turn locks; per-turn hard timeout; optional auto-pause on error; pacing delay between actions plus walk-time pause after movement.
- **Opt-in model** — world master switch + per-actor `flags.melting-pot.auto`; skips combatants while an owning player is actively connected; GM-client only.
- **Perception** — allegiance from Crucible's own disposition rules; distances (scene grid aware); health fractions incl. reserve-resource actors (heroes / Important adversaries); incapacitation & death.
- **Decision loop** — spends Action Points step by step: builds an attack pool from the prepared action registry **plus** composed spell actions (`spell.<rune>.<gesture>.<inflection>`), filters by affordability / range-fit / per-turn rejections, prefers melee in engagement and ranged at distance, breaks cost ties toward bigger hits, defends as filler.
- **Behavior profiles** — brute / skirmisher / artillery / guardian; auto-inference from equipped ranged weapons **and** attack spells, with **confidence + reasons** surfaced in the panel; per-actor override flag. Artillery holds ~70% of its longest attack reach and kites once per turn when an enemy closes inside half that distance.
- **Movement** — per-turn stride budget (6 strides × actor stride), v14 pathfinding `TokenDocument#move`, engagement-aware goal cells, **spacing** (cells adjacent to other creatures count as occupied — no stacking), artillery standoff + retreat, BFS approach that hops around blockers **and walls** (every path edge is collision-checked via `Token#checkCollision` type "move"; a walled-off goal falls back to the closest reachable cell), walk-time pacing, and tokens facing their direction of travel (core's own rotation rule, applied before each move).
- **Morale & engagement** — reactive strikes when a hostile disengages, flanking-aware target selection; per-combatant nerve 0–100 (waver → defensive posture, rout → flee), fearless + starting-nerve overrides. *(0.18.2: the "escape before retreats" preamble was removed — Crucible's escape is restraint-only, and physical `TokenDocument#move` bypasses the Move action so retreats never provoke strikes anyway.)*
- **Conditions** — prone combatants stand up through movement before fighting (physical moves apply the system's stand-up rule); exposed combatants hold their ground instead of pressing in.
- **Personality** — damage-aware attack ranking and a per-actor 0–100 aggression dial scaling finish-hunger, chase distance, and defend bias.
- **Safety** — "action spent no AP → abort turn" guard; per-turn timeout; lethal-blow guard with reserve-pool death semantics; turn snapshot + undo; GM-only.
- **Cinematics & observability** — speech-bubble combat lines with anti-spam, turn announcements, post-combat debrief whisper; public API (`setAutomationActive`, `forceAutomateTurn`, `undoBlock`, `trace.{summary,last,download}`).
- **Verticality (M9)** — level/elevation perception, 3D ranged range and melee gating, stair-seeking across levels, elevation-tracking approach moves.
- **GM focus fire (M10)** — encounter-scoped priority designation that overrides scoring and disposition, with all physical rules intact.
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
- ✅ Use `escape` before kiting/retreating so leaving engagement does not provoke strikes. *(superseded 0.18.2: escape is restraint-only — the preamble attempted it every flee turn and was refused 27 times live; physical moves bypass the Move action, so no disengage is needed.)*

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
- ✅ Elevation engagement (0.16.0): approach moves travel vertically toward the target's elevation (fly/climb by direction), with the movement workflow clamping every hop to the creature's own stride and the terrain surfaces — a hovering drake descends to fight, a ground hunter climbs toward an elevated foe, each at its legitimate speed. *(0.18.2: vertical displacement is reported separately as `verticalFt` and no longer inflates booked distance — only planar feet count against the stride budget.)*
- ⏳ High-ground preference and ledge-drop tactics — deferred.

### M10 — GM focus fire ✅ shipped in 0.15.0
- ✅ The GM targets one token and presses the Focus hotkey or panel button: every automated combatant makes it their priority target across rounds — overriding score and even disposition (neutrals and bystanders included) — until cleared.
- ✅ Physical rules still apply to a focused target: LOS, levels, and reach gate the attacks; "as needed" means the AI paths to it (stairs included) rather than shooting through walls.
- ✅ Cleared via the same controls, automatically when the target goes down, or with the combat itself. Public API: setFocus(tokenId)/clearFocus().

### M11 — Wiring integrity ✅ shipped in 0.16.3
- ✅ The attribution dispatcher's registrar had never been wired into `main.js` — damage-driven morale, grudges, and the debrief ledger were silently dead ever since the 0.8.x refactor introduced it. Registered, with a static wiring guard (`tests/wiring.test.mjs`) that fails when any registrar `main.js` imports goes uncalled.
- ✅ The `Dialogue Frequency` setting was registered but never read; `say()` now multiplies the per-context chance (default raised to 100 so out-of-the-box chatter is unchanged).

### M12 — Hidden-target pursuit ✅ shipped in 0.17.0
- ✅ Sightings: every enemy a combatant can see pins its cell and level into the combat memory's last-known store, refreshed on every perception step (`memory.noteSightings`).
- ✅ Hidden presences: perception stops discarding hidden tokens — they are listed identity-only (actor + token document), with their live position deliberately excluded from the snapshot so no decision can leak it (`perception.js` `snap.hidden`).
- ✅ Pursuit: with nothing visible to fight, the AI closes on the nearest fresh last-known cell and searches the spot once per turn (`search` action, invoked deliberately outside the UNSUPPORTED offensive pool), announcing "Hunting for …". GM focus fire can designate a hidden target through its sighting — the designation now reaches through concealment.
- ✅ Shared sightings: an ally's report is usable with passive awareness ≥ 12 — the same gate the system's own stealth loop sorts observers by (`compat.awarenessPassive`); own sightings are free. Entries expire after 3 rounds without re-sighting; dead/incapacitated presences are never hunted; wavering and exposed combatants hold ground instead.
- ⏳ Cross-level pursuit (a sighting on another level waits for now) and detection-mode differentiation (thermal vision, echolocation, blindsight nuance).

### M13 — AOE threat memory ✅ shipped in 0.18.0
- ✅ Threat attribution: scene regions are feared when a combatant's ActiveEffect references them (`system.regions` — Crucible keeps spell regions alive only while that effect lasts, so the threat expires with the spell naturally) or when they carry a `crucible.hazard` behavior (GM hazards). Decorative regions are ignored (`compat.regionThreats`).
- ✅ Shape awareness: rectangle, circle, ellipse, and polygon shapes are point-tested per cell; unknown shapes fail open. The 5e reference keeps a 2-round template memory because 5e templates are instantaneous — Crucible's persistent regions make the region's own lifetime the correct expiry, so no separate memory clock is needed.
- ✅ Movement integration: goal cells slide out of threatened ground (engagement, standoff, and flee candidates prefer safe cells, falling back to the threatened one only when nothing else exists), and long BFS routes path around threatened bands — with a "singed beats frozen" failsafe that walks the plain path when no safe route exists.
- ⏳ Decision-level threat use (choosing attacks or targets *because* of a hazard zone) and threat memory that outlives a vanished region.

## Competitive gap audit (vs `5e-npc-combat-automation` v1.0.0 — verified 2026-10)

The reference module ships ~25.1k lines (39 files) against Melting Pot's ~3.6k. The core loop is at parity — full turns, grudge-weighted targeting, morale with routing, behavior profiles, reactive strikes, elevation + level transitions, focus fire, undo, lethal-blow guard, speech bubbles, debrief, AI trace. This audit is the verified remainder. Crucibly, the feasibility column below **supersedes the "blocked on system APIs" notes in the older table and milestone deferrals**: re-testing the Crucible 0.10.2 source shows most of them are buildable now.

### Capability matrix

| Reference capability (file in the 5e module) | Melting Pot | Notes |
|---|---|---|
| Hidden-target pursuit: shared last-known positions, witnesses "shout" sightings, 3-round expiry, re-sighting refresh (`movement.js:2014`) | ✅ | 0.17.0 — last-known store in the combat memory, pursuit + `search`, ally reports gated on passive awareness, 3-round expiry; cross-level pursuit deferred |
| AOE threat memory: placed templates leave 2-round danger zones NPCs path around (`movement.js:910`) | ✅ | 0.18.0 — persistent spell regions + hazard regions are feared; goals slide out and BFS paths around (region lifetime is the natural expiry) |
| Cognitive profiles: INT/WIS tiers drive reroute chance, pathing quality, retreat sensitivity, movement imperfection (`behavior.js:61`, `movement.js:1441`) | ❌ | Every combatant paths perfectly |
| 29 archetypes + statblock-feature inference with confidence and "why" (`archetypes.js`, `ai-inference.js`) | 🟡 | 4 profiles, equipment-only inference |
| Spell AI depth: 11 categories, concentration management, upcasting checks, anti-repeat variety, per-archetype slot conservation, blast-shape origin search (`spell-ai.js`) | 🟡 | Heal/buff/region-cluster rules only |
| Reaction table: Shield, Counterspell, Parry, Cutting Words… with a one-per-round tracker (`automation.js:163`) | 🟡 | `reactiveStrike` on disengage only |
| Condition vocabulary: grappled, blinded, Command, Dominate, Haste/Slow, Sanctuary, silence (`conditions.js`, `effects.js`) | 🟡 | Crucible's own statuses flow through AP math; prone/exposed handled |
| Behaviors compete by score: attack / retreat / reposition / disengage / hold (`behavior.js:245`) | 🟡 | Fixed ordered pipeline in `decision.js` |
| Movement: flanking destinations, scoot-to-cover after shooting, doors, difficult terrain, dash, disengage-vs-eat-the-OA (`movement.js`) | 🟡 | Kiting / standoff / escape exist; no cover, doors, or terrain |
| Undo incl. spell slots, item charges, effect diff (`snapshot.js`) | 🟡 | Positions + resource pools |
| Tabbed settings app, 60+ settings in 8 tabs (`settings.js`, `settings-ui.js`) | 🟡 | 15 flat settings + panel |
| Cinematic spotlight turn card with camera pan, intent narration, language barriers, INT-gated speech, GM-authored dialogue journals (`spotlight.js`, `dialogue-*.js`, `narrate.js`) | ❌ | Bubbles + intent announcements + debrief only |
| Legendary actions with pause-and-continue; lair actions (`legendary.js`, `lair.js`) | ➖ | No Crucible equivalent — boss rank = big AP pool + heroism |
| Per-NPC target priority / never-target blacklist | ❌ | |
| First-run welcome + per-version release notes (`welcome.js`) | ❌ | |

### Crucible 0.10.2 feasibility (re-tested 2026-10)

Unblocked — the system now ships what these need:

- **Summons** — `conjure`/`create` gestures tag actions `"summon"` with `usage.summons` (`module/hooks/spellcraft.mjs:232`); the action's `confirm()` imports the compendium actor, spawns the token, and auto-enrolls it in combat (`module/const/action.mjs:588`). Melting Pot's dormant `summon` classification can simply execute.
- **Detection & stealth** — `token.canDetect(target, {modes})` / `filterDetected` (`module/canvas/token.mjs:93`), and hide/sneak/search actions that stamp concealment DCs (`module/hooks/action.mjs:1403`). Unblocks last-known-position pursuit.
- **AOE attribution** — actions create regions referenced by ActiveEffects (`module/models/action.mjs:1423`); the effect's `origin` carries the caster. Unblocks AOE threat memory for spell zones (GM-placed hazard regions attribute to a transient "Environment" actor — treat those as always-feared).
- **Taxonomy inference** — adversaries carry `details.archetype` / `details.taxonomy` (`module/models/actor-adversary.mjs:40`), with 39 taxonomy items, 88 adversary talents, and minion/normal/elite/boss threat ranks all machine-readable.
- **Groups** — `CrucibleActor.expandGroups`, `group.getOnlineActors()`, and per-member `useAction` proven in-system (`module/models/actor-group.mjs:520`). Member-level automation is feasible.

Still absent in-system: mechanical cover (approximate with visibility + engagement), legendary/lair actions, formal combo chains, mounted combat, rituals. Square grid remains a hard assumption (microgrid).

### Milestones M11–M20

The first three are the ones players feel at the table:

- **M11 — Wiring integrity** (shipped 0.16.3): wire the attribution dispatcher's registrar into `main.js` (it had never been invoked — damage-driven morale, grudges, and the debrief ledger were silently dead), make the `Dialogue Frequency` setting live, add a static wiring-guard test.
- **M12 — Hidden-target pursuit** (shipped 0.17.0): track a last-seen cell when a target breaks LOS or hides, pursue it, `search` on arrival, share sightings between allies (awareness-gated), expire after a few rounds. The biggest single behavioral gap.
- **M13 — AOE threat memory** (shipped 0.18.0): read region effects + origin attribution, path around threat cells for as long as the region persists.
- **M14 — Summons** (shipped 0.19.0): execute the classified `summon` spell path; summoned combatants are ordinary combatants the next time perception runs (wired to `SETTINGS.SUMMONS`).
- **M15 — Taxonomy-driven archetype inference** (shipped 0.19.0): read taxonomy/archetype/talents/threat rank into profile inference for richer confidence + "why this profile" lines.
- **M16 — Group automation** (shipped 0.19.0): expand group combatants into members and automate each member.
- **M17 — Behavior scoring + cognitive profiles** (partially shipped 0.19.0): `decision.js` resolves competing scored behaviors (attack / withdrawal / support / stand) with intellect-damped AI variety; full cognitive profiles deferred.
- **M18 — Movement tactics pack** (shipped 0.19.0): flanking destinations, post-attack repositioning to break line of sight (cover proxy), door-aware BFS and auto-opening unlocked doors.
- **M19 — Reaction table + condition behaviors** (shipped 0.19.0): Crucible 0.11.x message-triggered reactions (`gallowsHumor`, Inquisitor `reactiveStrike`, spell reactions); `restrained` actors proactively attempt `escape`.
- **M20 — GM tooling pack**: tabbed settings app, undo v2 (effects + pools), spotlight turn card, per-NPC target priority/blacklist, configurable trace buffer + post-to-chat summary, first-run welcome.

### Live-QA checklist (after M11–M13)

- Wound an automated combatant → its nerve drops (the trace row shows the morale event).
- Its attacker gains grudge weight — subsequent target selection prefers them.
- End a combat → the debrief whisper lists a damage MVP.
- Drag Dialogue Frequency 0 → 100 → chatter rate scales accordingly.
- Sneak a hostile token (hide) mid-combat → the automated hunter walks to where it was last seen, searches, and announces "Hunting for …".
- The hidden token stays hidden while its spot is searched → the hunter searches once per turn, then defends; after 3 rounds the trail goes cold.
- A second automated combatant with low awareness does not join the hunt unless it saw the target itself; focus-firing the hidden token sends everyone (within the same level) to its last-known position.
- Drop a persistent area spell (or a hazard region) between an automated combatant and its target → the approach path bends around the zone; when the spell's effect expires, the zone is walked through again.


## AI behavior pass (GitHub issues #1–#15)

Tracked as GitHub issues and shipped on `ai-behavior-batch-1` in four batches, each with regression tests (`tests/ai-behavior-batch{1..4}.test.mjs`):

- **Batch 1 — fixes (#1–#5):** kite plans were swallowed as "in-standoff" so artillery never backed away (and then defended with a valid attack in hand); skirmisher strike-and-fade no longer depends on restraint-only `escape`, retreats instead of re-engaging, and ends movement after fading; region spells skip blasts that would catch allies; heals only target allies in reach; the fallen no longer count toward outnumbering.
- **Batch 2 — smarter choices (#6–#8):** `evaluation.js` models Crucible's attack math (3d8 + bonuses > defense; overflow × multiplier + base − resistance; spells test `usage.defenseType`); attacks are chosen as the opening move of the best expected-damage AP sequence; targeting adds a kill bonus and a threat score (best hit, damage dealt, healer role).
- **Batch 3 — morale & group play (#9–#11, #14):** positive morale events, leader death and leader aura, healing steadies, cornered routers fight back; tactical withdrawal toward a healer / behind the line; "AI Variety" setting (softmax among near-best targets, damped by intellect); guardian bodyguarding, coordinated finishes, synchronized charges.
- **Batch 4 — architecture & movement (#12, #13, #15):** `decide()` resolves support / withdrawal / stand / attack as competing scored behaviors (`TUNING.behavior`); melee approaches prefer cells across from engaged allies; level transitions are ranked by BFS walking distance.
- **Batch 5 — audit & correctness (#16–#24):** canonical `compat.actorKey(actor)` (`uuid ?? token.id ?? id`) fixes unlinked-token collisions across attribution, morale, memory, debrief, threats, and undo (which also restores elevation/level and synthetic actors directly); Crucible `wounds` direction fixed in `attribution.js`; `compat.engagementReachFeet()` replaces `movement.engagement` flanking capacity in reactions and strike-and-fade; `killAssessment` honors reserve pools; caster-centered AOE (`pulse`/`aura`) and self-blast checks fixed (without blocking directional `cone`/`fan`/`ray`); zero-EV/invulnerable targets skipped and deprioritized; `perception.js` honors `token.canDetect()` for non-friendly stealth; `chargeHold` deferred until defend succeeds; `spellActions` and transition BFS cached.
- **Batches 6–8 — audit fixes & M14/M15/M16/M18/M19 (#26–#35, v0.19.0):** unlinked token sheet edits write only the changed field to `app.actor`; `isLethalBlow` handles target-scoped & multi-target AOE rolls; panel focus button guards on active combat; dialogue orders `rout`/`waver` before `engage` and wires `heal`/`defend`; `module.json`/`package.json` aligned at `0.19.0` (Foundry `14.370`, Crucible `0.11.3`); taxonomy & talent-driven archetype inference (M15); summon spell execution wired to `SETTINGS.SUMMONS` (M14); proactive `escape` when `restrained` + Crucible 0.11.x message reactions `gallowsHumor`, Inquisitor `reactiveStrike` (M19); door-aware BFS + auto-open + artillery post-attack cover (M18); group actor member automation (M16).
- **Crucible 0.11.3 compatibility & full-codebase audit (#36–#47, v0.19.0):** fixed `regionThreats()` on Foundry `EmbeddedCollection`, iconic spell composition/restoration detection, `reaction.js` action IDs & serialized target UUIDs, `isLethalBlow()` per-target scoping & `crucible.autoConfirm` handling, actor sheet tab persistence & group sheet support, reserve-pool attribution & morale undo & non-combat subtype guard, multi-client GM guards in `morale.js`/`debrief.js`, engine lifecycle/concurrency & group turn safety, movement (`standoffCell` kiting direction, vertical-only cornered false positive, door BFS / `coverCell` / even-width tokens), AI decision/morale/targeting (`chooseVaried` NaN guard, clamped `edgeDistanceFeet`, heal `supportPlan`), and UI/settings/packaging hygiene.

## Review fixes (0.8.x)

An external code review (post-0.8.0) found and this release fixed: a ReferenceError in the turn loop ('getMemory(combat)' referencing an out-of-scope binding — regressed in the 0.8.0 refactor and missed because engine.js has no unit coverage), a NaN morale path that persisted corrupted flags, duplicate setting registration, a destructive shared attribution baseline that starved grudge/debrief tracking, the lethal-blow guard checking the attack roll instead of the resolved damage record, token x/y treated as center when it is the top-left corner (verified live), and several smaller items. The attribution pipeline is now a single dispatcher with registered consumers.

## Wiring fix (0.16.3)

The 0.8.x fix that created the attribution dispatcher never wired its registrar into `main.js` — `registerAttributionHooks()` existed and had consumers, but nothing ever called it, so every release since has silently run without damage-driven morale, grudge-weighted targeting, or the debrief damage ledger (verified against `e50a0ac`: the regression shipped with the fix that was meant to end attribution bugs). Also fixed here: the `Dialogue Frequency` setting was registered but never read — `say()` gated on hardcoded per-context rolls; it now multiplies the per-context chance (default raised to 100 so out-of-the-box chatter is unchanged). New coverage: `tests/attribution.test.mjs` (baselines, single dispatch, reserve pools, attacker attribution) and `tests/wiring.test.mjs`, a static guard asserting every registrar `main.js` imports is actually invoked — the whole "registered-but-never-called" class is now a test failure.

## Live-run fixes (0.18.2)

A live E2E run (37 rounds on a flat map, trace `ember-run-trace.jsonl`) plus a table report from an
elevation-banded scene surfaced six defects; each is fixed with a fails-without regression test
(suite 188 → 250), and a 5-lens review swarm over the diffs drove a fix wave on top:

- ✅ **Rout stall (F1)** — the engine no longer injects Crucible's `escape` before flee/kite
  (it is restraint-only, so the attempt was a guaranteed refusal — 27 wasted `⚠ escape` turns);
  a TURN_TIMEOUT under autocycle now advances the tracker; turn-scoped abort tokens stop
  abandoned `runTurn` zombies from double-recording; a successful flee hop zeroes the movement
  budget; the flee loop breaks when the budget is spent instead of spinning no-op steps; pacing
  is counted against the timeout so a fully-moving turn ends cleanly.
- ✅ **Guardian passivity (F2)** — target scoring no longer taxes the acting actor for its own
  engagement (Crucible engagement is symmetric), and social penalties are denominated in
  distance-equivalent feet with a hard cap — an adjacent engaged enemy now outranks a distant
  unengaged one for every profile and at both aggression extremes (a guardian went 35 live turns
  with 0 attack plans).
- ✅ **Movement accounting (F3)** — `moveTowards` reports planar and vertical displacement
  separately; only planar feet are booked against the stride budget and the trace `feet` column
  (elevation used to inflate booked distance up to 2×); hop clamping plus de-overlap/stand
  budget gates close sub-cell overshoots; `recordPlanTarget` writes persistence for move/flee
  plans so chases stop re-rolling their target every step.
- ✅ **Ghost targets (F4)** — perception intersects enemies/allies with active non-defeated
  combatant tokens once combat has started, scoped to the viewed scene (a second simultaneous
  combat no longer empties the first encounter's enemy list); `all` stays unfiltered and GM
  focus-fire still reaches bystanders.
- ✅ **round:null trace rows (F5)** — trace rows capture round/turn/combatId from the combat
  argument at turn start instead of the `game.combat` global (round transitions nulled it and
  degenerated the duplicate-turn lock); the turn's memory store is threaded explicitly (a global
  re-derive mid-transition reset the whole store); rows gain additive `turn`, `verticalFt`, and
  `timedOut` fields; an abandoned turn emits exactly one stall row; the trace honors the
  `traceBuffer` setting (it was registered-but-never-read, silently truncating long fights).
- ✅ **Elevation-only dead-end (F6)** — a target that differs only in elevation (hovering
  fliers; level ids equal or both unset) no longer sends every combatant stair-hunting into
  defend-forever (a 14-combatant table encounter ran 46 rounds of mutual pacifism this way);
  the elevation-aware approach move engages it, stair hunts are reserved for genuine levelId
  mismatches, unusable transitions are skipped in favor of usable ones, and all-serving
  transitions resolve their destination from the scene's elevation bands.

Review-fix pass on top of the swarm findings: `recordPlanTarget`/`stateFor` thread the triggering
combat explicitly (a global re-derive mid-transition could reset the shared memory store), flee
plans no longer broadcast their pursuer into `sharedTargets`, the abort token fires before the
timeout rejection, a turn-start notify throw releases the duplicate lock, the move watchdog stops
the still-pending workflow and `changeLevel` reports blocked moves honestly, and the move
watchdog budget is a tuning constant.

Trace note for analysis: from 0.18.2 `feet` is planar only (vertical change rides in
`verticalFt`), `turn` is present on every row, and timed-out turns carry `timedOut: true` with
zero actions — pre-0.18.2 exports are not directly comparable on the `feet` column.

Known issues (deliberately deferred, documented so they aren't rediscovered):
- `persistenceBonus` (25) and grudge weights are absolute score points against the new
  feet-denominated social penalties — a memory-pinned distant target can outrank an adjacent one
  (guardian: up to ~68 ft) by design; revisit if it reads as target-locking.
- `crossLevelPenalty` (30) / `blindTargetPenalty` (30) are flat: in mixed fights a hovering enemy
  is systematically deprioritized until all ground foes within ~88-163 ft are dead.
- `meleeBandFeet` compares center-to-center distance, so the engaging-tax halving misses
  edge-adjacent large tokens (bounded by the social cap).
- Two simultaneous combats on the SAME scene still share the `game.combat` membership filter.
- A timed-out row books `actions: 0` even if the zombie's in-flight step completed work; a
  zombie wedged on an await that never settles (no executor watchdog yet) holds its duplicate
  lock until the combat is deleted.
- Core fires `combatRound` before the round update applies (client combat.mjs:241) — an idle
  boundary chain can re-run the previous combatant's settled turn once (masked under autocycle).
- Opt-in flags on UNLINKED tokens (multi-token adversaries) may not survive page loads /
  server restarts when set through the synthetic actor document — re-tick the panel checkbox
  per session, or link the tokens, so automated adversaries stay opted in.

## Testing & development

- `npm test` runs 377 unit tests across 131 suites (Node's built-in runner, no dependencies) over the decision pipeline, expected-value/AP planning, target scoring, morale transitions, memory, compat classification, movement planning & door-aware BFS, profile/taxonomy inference, condition behaviors, group automation, reactions, the attribution dispatcher, the dialogue gate, hidden-target pursuit, AOE threat regions, Crucible 0.11.3 compatibility, and the entry-point wiring guard — via `tests/helpers/mock.mjs`, a Foundry-globals mock. (0.11.0 switched the runner to a directory glob: the archetypes, approach, and damage-rank files had been silently excluded by the explicit file list.)
- The suite is the regression net for tuning changes and refactors; the BehaviorContext refactor (0.8.0) was performed under it.
- Known untested paths: executor message confirmation (integration-level), reaction watcher timing, snapshot restore against a live scene, and the sheet-tab DOM injection (needs a live Crucible sheet). These are covered by manual browser testing instead.

## Architectural notes

- `decision.js` will be refactored toward the reference's pattern: one `BehaviorContext` built per turn (perception + memory + conditions), then pure scoring functions — keeps decision logic testable as features stack.
- `settings.js` will outgrow the simple panel → tabbed config application (like the reference) around M6.
- Everything Crucible-touching stays in `compat.js`; the system is pre-1.0.
