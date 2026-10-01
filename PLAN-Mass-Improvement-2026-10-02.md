# Mass Improvement Day — 2026-10-02 (M14–M20 parallel push)

**Baseline:** v0.18.0 (`200383f`), 188 unit tests green, clean tree, competitive-gap audit current in ROADMAP.md.
**Mission:** close as much of M14–M20 as one day allows, running parallel agents wherever the file graph allows. This file is the orchestrator's runbook — tick the checkboxes as phases complete, delete the file (or fold it into ROADMAP.md) when the day is done.

## Ground rules (every agent)

1. **Architecture:** all Crucible/Foundry API access goes through `scripts/compat.js`; all heuristic constants in `scripts/tuning.js`; tests are mock-based (`tests/helpers/mock.mjs`, node:test, zero dependencies).
2. **File ownership is absolute.** Agents share one working tree — an agent never edits a file another agent owns (map below). Additions to shared seams (`compat.js`, `settings.js`, `main.js`) are pre-staged by the orchestrator in Phase 0, not edited by agents.
3. **Definition of done (per agent):** `npm test` fully green including its new tests; no TODO/FIXME left behind; a report back with files touched, tests added, and any deviations from the brief.
4. **Orchestrator merges sequentially** (A → B → C → D), re-running the suite after each merge, committing per milestone (this repo keeps one commit per version).
5. **Blocked ≠ silent:** if a system API or content gap blocks a brief item, report it and ship the rest — never fake it. Known example: `search` sits in `decision.js` UNSUPPORTED and hidden-pursuit invokes it deliberately; follow that pattern for any deliberate exception.

## File-ownership conflict map

| File | Phase 1 | Phase 3 | Phase 4 |
|---|---|---|---|
| `scripts/decision.js` | A (summons) | F (behavior scoring) | H (condition behaviors, post-F) |
| `scripts/archetypes.js` | B | — | — |
| `scripts/engine.js` | C (groups) | E (characterization tests only) | — |
| `scripts/perception.js` | C | — | — |
| `scripts/movement.js` | — | F | G (M18) |
| `scripts/ui.js`, `templates/`, `styles/` | D | — | — |
| `scripts/snapshot.js`, `scripts/trace.js` | D | — | — |
| `scripts/compat.js`, `scripts/settings.js`, `scripts/main.js` | **nobody** (pre-staged Phase 0) | **nobody** | **nobody** (orchestrator only) |

## Phase 0 — orchestrator (≈15 min)

- [ ] Baseline: `npm test` green, `git status` clean, note HEAD hash.
- [ ] Pre-stage shared seams in **one commit** (`plan: pre-stage shared seams for M14–M20`):
  - `compat.js`: `taxonomyOf(actor)` (reads `actor.system.details.taxonomy`/`archetype`), `actorTalents(actor)` (adversary talent ids/names), `threatRank(actor)` (`system.advancement.rank`), `groupMembers(combatant)` (via `CrucibleActor.expandGroups`), each with mock-shaped unit tests in `tests/compat.test.mjs`.
  - `settings.js`: `SETTINGS.SUMMONS` ("summons", Boolean, default true) + `SETTINGS.TRACE_BUFFER` ("traceBuffer", Number, default 200, range 50–2000) registered; panel toggles come later with their owners.
  - `tests/wiring.test.mjs`: nothing (generic imported-and-called check covers new registrars automatically).

## Phase 1 — four agents in parallel

### Agent A — M14 Summons
- Owns: `scripts/decision.js`, `scripts/tuning.js`, `tests/summons.test.mjs`.
- Remove `"summon"` from the UNSUPPORTED set and add a summon branch to the support phase: before offense, if a classified summon spell action is affordable and not rejected, cast it through the normal pipeline (the system's own `confirm()` spawns the token, enrolls the combatant, and applies the lifetime effect — the module does nothing else on arrival; perception picks the summon up next turn naturally).
- Gate on the pre-staged `SETTINGS.SUMMONS`. No new compat calls. Guard: summon spells are not attack actions, so removing UNSUPPORTED must not leak them into the attack pool (assert this in tests — mock already has `SYSTEM.ACTION.TARGET_TYPES.summon`).
- Done-when: decision returns a summon-cast plan ahead of offense when affordable; tests cover ordering, affordability, rejection fallback, and pool non-leak.

### Agent B — M15 Taxonomy-driven archetype inference
- Owns: `scripts/archetypes.js`, `tests/archetypes.test.mjs` (extend).
- Extend inference: consume `compat.taxonomyOf` / `compat.actorTalents` / `compat.threatRank` and map creature category + adversary talents (Flight, Swarm, Blindsight, Pouncing_Strike…) onto the four profiles with confidence + reasons; equipment signals remain the fallback; `inferenceLine` shows the new evidence. Elite/boss rank biases guardian/brute weights (existing `isBossLike` semantics).
- Done-when: taxonomy-bearing adversaries infer with taxonomy-backed reasons in the line + trace; actors without taxonomy degrade to today's equipment inference exactly.

### Agent C — M16 Group automation
- Owns: `scripts/engine.js`, `scripts/perception.js`, `tests/group.test.mjs`.
- Perception: expand group combatants into member actors (`compat.groupMembers`) so members are perceivable individually. Engine: when the *group document's* turn arrives and the group is opted in, run a per-member sequence — each online member gets the normal gate (active-owner skip, dead/incapacitated skip) and a bounded slice of the turn (reuse `runTurn` per member with its own AP loop; shared hard timeout + shared action cap).
- Conservative semantics: automate a group only when the group actor carries `flags.melting-pot.auto`; a member with an active player owner is skipped inside the sequence.
- Done-when: an opted-in group's members act on the group's turn; non-opted groups behave exactly as today; tests cover expansion, member skips, and the per-member AP loop.

### Agent D — M20 GM tooling pack, slice 1
- Owns: `scripts/ui.js`, `scripts/snapshot.js`, `scripts/trace.js`, `scripts/welcome.js` (new), `templates/`, `styles/`, `lang/en.json`, `tests/` additions.
- Tabbed settings application: render the settings registry into tabs (General / Combat / Movement / Spells / Dialogue / AI & Morale / Debug), single source of truth, diff-based save — the reference module's `settings-ui.js` pattern, Crucible-native.
- Undo v2: snapshot per-actor effect ids before the block; restore deletes effects created during it (pools + positions already covered).
- Trace: honor `SETTINGS.TRACE_BUFFER`; add `trace.postSummaryToChat()`.
- First-run welcome + per-version release notes (once per version, dismissible).
- **Timebox:** if the tabbed app runs long, ship welcome + trace + undo-v2 first — the tabbed app can become slice 2.

### Phase 1 exit (orchestrator)
- [ ] Merge A → B → C → D, suite green after each; commits: `Summons: light up the dormant summon-spell path (v0.19.0)`, `Taxonomy-driven archetype inference (v0.20.0)`, `Group member-level automation (v0.21.0)`, `GM tooling pack slice 1: settings tabs, undo v2, welcome (v0.22.0)`.

## Phase 2 — engine characterization (one agent, before the refactor)

- [ ] **Agent E** — `tests/engine.test.mjs` only (no source edits): characterize `runTurn` and the gating chain with the mock (opt-in/owner/dead gates, AP loop, rejection continue, AP-not-spent abort, skirmisher fade, lethal-hold break). This is the safety net for the M17 refactor — the 0.8.0 ReferenceError shipped because engine.js had no coverage.

## Phase 3 — the refactor (one strong agent, sequential)

- [ ] **Agent F — M17 Behavior scoring + cognitive profiles.** Owns: `scripts/decision.js`, `scripts/movement.js`, `scripts/tuning.js`.
  - The five behaviors (attack / retreat / reposition / disengage / hold) compete by score in the mid-pipeline; special stages keep their fixed slots (rout flee, GM focus, prone stand-up, hidden pursuit, summon support, level transitions).
  - Cognitive profile from taxonomy/awareness (pre-staged readers): pathing quality, reroute chance, retreat sensitivity, movement imperfection — low-awareness creatures crowd and blunder, high-awareness path well (the 5e module's INT/WIS tiers, Crucible-native).
  - Contract: all 188+ existing tests keep passing (adjust expectations only where behavior intentionally changes, and list each change in the report); new scoring tests added. Commit `Behavior scoring + cognitive profiles (v0.23.0)`.

## Phase 4 — two agents in parallel (after F)

- [ ] **Agent G — M18 Movement tactics pack.** Owns: `scripts/movement.js`. Flanking destinations (seek the cell that raises the target's Flanked stage, not just score flanked targets), scoot-after-ranged (step out of sight using visibility, ranged profiles with AP to spare), doors (open unlocked blockers once per turn if the scene has them). Commit `Movement tactics pack (v0.24.0)`.
- [ ] **Agent H — M19 Reactions + condition behaviors.** Owns: new `scripts/reactions.js`, `scripts/main.js` (orchestrator applies the 3-line wiring), `scripts/decision.js` (post-F). Hook-driven reaction triggers (counterspell/intercept/interpose via Crucible's action-message hooks) with a one-per-round tracker — **default OFF** (the 5e module ships OA/reactions off because they interrupt players; copy that lesson). Condition behaviors: grappled tries escape, blinded closes or holds. Commit `Reaction table + condition behaviors (v0.25.0)`.

## Phase 5 — docs & close-out

- [ ] **Agent I — docs sync:** ROADMAP (matrix rows + milestone sections for M14–M19, test counts), README (feature bullets, known limitations, roadmap paragraph), live-QA checklist extension, lang audit. Version numbers ride the per-milestone commits; final `git log` review.
- [ ] Orchestrator: full suite, wiring guard green, delete/merge this plan file, push decision left to the user.

## Risk register

| Risk | Mitigation |
|---|---|
| Summon content in Crucible 0.10.2 is thin — casts may be untestable live | Unit tests mock the action path; flag for live-QA rather than blocking |
| M17 refactor regresses decision behavior | Agent E's characterization tests run first; keep the BehaviorContext shape |
| Group semantics differ from expectations | Conservative opt-in gating; skip-on-owner preserved |
| Parallel agents collide | Strict ownership map; shared seams pre-staged; merges sequential with suite gates |
| Session dies mid-day | Commit after every phase; checkboxes above track resume point |

## Resume protocol (if the day starts from a cold session)

1. Read this file + `ROADMAP.md` audit section; check `git log --oneline -12` against the checkboxes.
2. Start from the first unticked phase; re-run `npm test` before dispatching agents.
3. Say "execute the plan" — the briefs below are paste-ready.

---

## Paste-ready agent briefs

(Each brief is self-contained; hand it to the agent verbatim along with its file-ownership list.)

**A (M14 Summons):**
> In D:\Coding\Reps\melting-pot: implement M14 summons. Read ROADMAP.md §M13 for style and `scripts/decision.js` (UNSUPPORTED set, `supportPlan`) first. Remove "summon" from UNSUPPORTED; add a summon branch to the support phase that casts the best affordable, non-rejected summon-classified spell action (compat.spellKind === "summon") through the standard plan shape, gated on `getSetting(SETTINGS.HIDDEN_PURSUIT)`-style via the pre-staged SETTINGS.SUMMONS. The system's own confirm() spawns the creature — add nothing on arrival. Do not let summon actions enter the attack pool (add a test asserting that). Add tests/summons.test.mjs using tests/helpers/mock.mjs conventions (installMockSpellAction, makeSpell). Rules: only touch scripts/decision.js, scripts/tuning.js, tests/summons.test.mjs; npm test must be fully green; report files/tests/deviations.

**B (M15 Taxonomy inference):**
> In D:\Coding\Reps\melting-pot: implement M15 taxonomy-driven archetype inference. Use the pre-staged compat helpers (taxonomyOf, actorTalents, threatRank — see scripts/compat.js). Extend scripts/archetypes.js inference: creature category + adversary talents map onto brute/skirmisher/artillery/guardian weights with confidence and reason strings; equipment-only inference stays as the exact fallback when no taxonomy exists; extend inferenceLine. Update tests/archetypes.test.mjs with taxonomy-bearing and taxonomy-free actors. Only touch scripts/archetypes.js and tests/archetypes.test.mjs; npm test green; report.

**C (M16 Groups):**
> In D:\Coding\Reps\melting-pot: implement M16 group member-level automation. Use compat.groupMembers (pre-staged; wraps CrucibleActor.expandGroups). scripts/perception.js: expand group combatants into member actors so members are individually perceivable. scripts/engine.js: when a group actor's turn arrives and the GROUP actor carries flags.melting-pot.auto, run each online member through the normal gates (active-owner skip, incapacitated skip) and a bounded runTurn slice under the shared turn timeout and action cap. Preserve today's behavior for non-opted groups. Add tests/group.test.mjs. Only touch scripts/engine.js, scripts/perception.js, tests/group.test.mjs; npm test green; report.

**D (M20 slice 1):**
> In D:\Coding\Reps\melting-pot: implement the GM tooling pack slice 1. (1) scripts/snapshot.js: record per-actor effect ids in the pre-automation snapshot; Undo deletes effects created during the block. (2) scripts/trace.js: honor the pre-staged SETTINGS.TRACE_BUFFER; add api trace.postSummaryToChat(). (3) scripts/welcome.js (new): first-run + per-version release-notes dialog, dismissible, registered from init. (4) If time remains: tabbed settings application rendering the settings registry (General/Combat/Movement/Spells/Dialogue/AI & Morale/Debug). Owns scripts/ui.js, scripts/snapshot.js, scripts/trace.js, scripts/welcome.js, templates/, styles/, lang/en.json, tests/. npm test green; report.

**E (Engine characterization):**
> In D:\Coding\Reps\melting-pot: write tests/engine.test.mjs characterizing scripts/engine.js with tests/helpers/mock.mjs — no source edits. Cover: gating order (master switch, GM, pause, opt-in, active-owner, dead/incapacitated + auto-cycle cap, duplicate-turn lock), the runTurn AP loop (decide/execute/re-snapshot), rejection-continue, AP-not-spent abort, skirmisher strike-and-fade, lethal-hold turn end, timeout path. Where hooks must fire, use Hooks.callAll. If something is untestable without source changes, list it in the report instead of changing source. npm test green; report.

**F (M17 refactor):**
> In D:\Coding\Reps\melting-pot: implement M17 behavior scoring + cognitive profiles. Refactor scripts/decision.js so attack / retreat / reposition / disengage / hold compete by score in the mid-pipeline while fixed stages keep their slots (rout, GM focus, prone stand-up, hidden pursuit, summon support, level transitions). Derive a cognitive profile from the pre-staged compat readers (taxonomy/awareness): pathing quality, reroute chance, retreat sensitivity, movement imperfection (low-awareness creatures crowd walls and rarely reroute; high-awareness path well) — wire it through scripts/movement.js goal selection and scripts/tuning.js. CONTRACT: the full existing suite keeps passing; expectation changes must be intentional and listed in your report. Add scoring + cognitive-profile tests. Owns scripts/decision.js, scripts/movement.js, scripts/tuning.js. npm test green; report.

**G (M18 movement pack):**
> In D:\Coding\Reps\melting-pot: implement M18 movement tactics in scripts/movement.js (+tests/movement additions). (1) Flanking destinations: when engaging, prefer the free cell that would raise the target's Flanked stage (token.getFlankingAgainst) over the merely-nearest cell. (2) Scoot-after-ranged: after a ranged hit with AP to spare, step to a nearby cell that breaks line of sight (compat sight checks). (3) Doors: if the scene has doors on the path, open unlocked ones once per turn. Keep every new constant in scripts/tuning.js. npm test green; report.

**H (M19 reactions + conditions):**
> In D:\Coding\Reps\melting-pot: implement M19. (1) New scripts/reactions.js: watch Crucible action messages on hooks and spend the actor's Reaction on intercept/interpose/counterspell-style responses per the system's own hooks; one reaction per round per actor; world toggle DEFAULT OFF (reactions interrupt players — the 5e reference ships them off for the same reason). Provide registerReactionsHooks for the orchestrator to wire into scripts/main.js (do not edit main.js yourself). (2) In scripts/decision.js (post-M17): grappled combatants attempt escape before attacking; blinded ones close or hold instead of firing. Add tests. Owns scripts/reactions.js, scripts/decision.js, tests/reactions.test.mjs. npm test green; report.

**I (Docs sync):**
> In D:\Coding\Reps\melting-pot: sync all documentation with the day's shipped milestones. ROADMAP.md: flip matrix rows, add milestone sections in the established style, update test counts and the live-QA checklist. README.md: feature bullets, known limitations, roadmap paragraph. Keep the audit table honest (✅/🟡/❌ with file refs). No source changes. Report a diff summary.
