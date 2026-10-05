# PLAN — Live-Run Fixes (2026-10-05) — v0.18.2

**Baseline:** module 0.18.0 (working tree; commit `7f804fa` pre-staged M14-M20 seams labeled v0.18.1), 188 unit tests green, tree clean.
**Mission:** fix the five defects surfaced by the live ember E2E run (37 rounds, trace: `ember-run-trace.jsonl`, 171 rows), verified by a full live re-run of the same scenario.
**This file is the orchestrator runbook.** Tick checkboxes as phases complete; fold into ROADMAP.md at docs sync.

---

## Ground rules (every agent)

1. All Crucible/system API access stays in `scripts/compat.js` (never call system internals elsewhere).
2. All behavior constants go in `scripts/tuning.js` with a comment explaining the value.
3. Tests are zero-dependency (`node --test`), mock-first import order (`import "./helpers/mock.mjs"` first), `resetWorld()` per test.
4. **Absolute file ownership** — never edit a file another agent owns. Shared seams (`compat.js`, `tests/helpers/mock.mjs`) were pre-staged by the orchestrator; if a seam is missing, report blocked instead of editing.
5. Definition of done: `npm test` fully green including new tests; no TODO/FIXME left; report = files touched / tests added / deviations.
6. Every fix lands with a regression test that **fails without the fix** (verify by stashing).
7. Reviewers are read-only: findings in the format `[P0|P1|P2] file:line — issue — evidence — suggested fix`. P0 = crash/dead feature, P1 = wrong behavior, P2 = latent/quality.
8. Blocked ≠ silent — report it.

## Root-cause map (verified)

| # | Symptom (live trace) | Root cause | Fix home |
|---|---|---|---|
| F1 | `⚠ escape` ×27, combat stalls on routing combatants, 120s zombie rows | engine injects Crucible `escape` before flee/kite (`engine.js:223-231`); system refuses it (restraint-only, `crucible-master/module/hooks/action.mjs:659-671`) and the module records the expected refusal as rejected; `TURN_TIMEOUT` catch (`engine.js:157-168`) never advances the tracker under autocycle; abandoned `runTurn` zombies keep running (lock released in `finally`, `engine.js:169-171`); flee loop never zeroes the budget on success (only kite does, `engine.js:256`); pacing (10 steps × delay + settle + walk pace) can exceed the timeout alone | Agent A |
| F2 | guardian: 0 attack plans in 35 turns, 0 damage all fight | target scoring inversion: `alliesEngaging` counts the actor itself (`targeting.js:53-55`; engagement is symmetric in Crucible), social penalties (spread 15 + engaging 8, `tuning.js:30-31`) dominate distance (0.4/ft) and the guardian's weak bonuses (finish 10/flank 4) can't offset; non-attacking actors never write `lastTargets` (recording only on attack plans, `engine.js:275-279`) so persistence never stabilizes | Agent B + C (persistence), A (recording hook) |
| F3 | trace books 25-76 ft/turn while displacement is ~half; chases stall ~50ft apart | `feet` = per-hop path length with elevation folded in (`movement.js:391-393`), target re-picked every step with no persistence → zigzag books ~2× net displacement | Agent C |
| F4 | artillery shoots a token removed from combat | perception builds enemies from scene tokens by disposition (`perception.js:47-83`), never intersected with combat membership | Agent B |
| F5 | `round:null` trace rows, duplicate rows after timeouts | `engine.js:332` reads global `game.combat` at turn end instead of the `combat` argument; round transitions null it; duplicate-lock key degenerates | Agent A |

## File-ownership conflict map

| File | Phase 1 | Phase 3 (fix wave) |
|---|---|---|
| `scripts/engine.js`, `scripts/trace.js`, `scripts/morale.js` | **Agent A** | Agent on triage |
| `scripts/targeting.js`, `scripts/perception.js`, `scripts/tuning.js` | **Agent B** | Agent on triage |
| `scripts/movement.js`, `scripts/memory.js`, `scripts/decision.js` | **Agent C** | Agent on triage |
| `scripts/compat.js`, `tests/helpers/mock.mjs` | **nobody** (pre-staged, Phase 0) | orchestrator |
| `tests/retreat.test.mjs`, `tests/engine.test.mjs` (new) | **Agent A** | Agent on triage |
| `tests/targeting.test.mjs`, `tests/hidden.test.mjs` | **Agent B** | Agent on triage |
| `tests/movement.test.mjs`, `tests/memory.test.mjs`, `tests/decision.test.mjs` | **Agent C** | Agent on triage |
| `ROADMAP.md`, `README.md`, `module.json` | **nobody** (docs sync, Phase 4) | orchestrator |

**Pre-staged interface (do not change signatures):**
- `compat.canActorUseAction(actor, actionId)` → cheap refusal precheck; currently models escape's restraint requirement (mirrors `HOOKS.escape.canUse`); unknown actions → true.
- `compat.moveTokenTo(...)` now races `tokenDocument.move()` against a 15s watchdog → resolves `false` (blocked) instead of hanging; calls `stopMovement?.()` before re-issuing.
- `memory.recordPlanTarget(actor, plan)` → Agent C implements; Agent A's engine calls it for every `plan.target`-bearing plan (attack, move, flee).

---

## Phase 0 — orchestrator: runbook + shared seams `- [ ]`

- [ ] This runbook committed (`Plan: live-run fix program F1-F5 (v0.18.2)`).
- [ ] `compat.js`: `canActorUseAction` + move watchdog + `stopMovement` before re-move.
- [ ] `mock.mjs`: `makeCombatant(actor, token, {defeated})` linking combatants to tokens.
- [ ] `npm test` green after seams (existing 188 tests unbroken).
- [ ] Commit (`plan: pre-stage shared seams for live-run fixes (v0.18.2)`).

## Phase 1 — three parallel fix agents `- [ ]`

Briefs are paste-ready (each ends with the rules line). Each agent works on its own branch-less working tree sequentially; orchestrator merges in order A → B → C with `npm test` between.

### Agent A — F1 + F5: turn lifecycle (retreat, timeout, zombies, round capture)

```text
You are Agent A on the melting-pot repo (Foundry VTT combat-AI module).
Owns (absolute — touch nothing else): scripts/engine.js, scripts/trace.js,
scripts/morale.js, tests/retreat.test.mjs (new), tests/engine.test.mjs (new).

Context: a live 37-round run (ember-run-trace.jsonl) showed routing combatants
stalling the whole fight. Verified root causes:
1. engine.js:223-231 injects Crucible's "escape" action before every flee/kite
   plan. The system refuses it (escape is restraint-only) and the refusal is
   recorded in the trace errors column ("⚠ escape") every turn — 27 turns wasted.
   Physical TokenDocument#move bypasses the Move action, so no disengage
   preamble is needed at all.
2. engine.js:157-168 — the TURN_TIMEOUT catch only warns; under AUTOCYCLE the
   tracker is never advanced, so one wedged turn pins the combat forever.
3. Promise.race does not cancel runTurn: the abandoned zombie keeps running,
   the duplicate-turn lock is deleted in finally (engine.js:169-171), and the
   zombie later records duplicate trace rows (two rows share timestamps
   11:34:09.727 in the capture).
4. engine.js:256 zeroes the movement budget only for kite plans, not flee —
   a successful flee hop-loops to the ACTION_CAP, maximizing exposure to the
   timeout. Flee should stop once it has put real distance in (zero the budget
   on a successful flee hop like kite does).
5. engine.js:332 reads the global game.combat?.round for the trace row at turn
   END; during round transitions it is null (round:null rows) and the
   duplicate-lock key degenerates. Capture round/turn from the `combat`
   argument at turn start and pass them into recordTrace.
6. A flee turn can exceed the timeout on pacing alone (10 steps × TURN_DELAY +
   per-move settle + walk pace). Track elapsed time across steps and stop
   starting new steps once the remaining timeout budget cannot fit another
   paced step (end the turn cleanly instead of racing the timeout).

Implement:
- In the flee/kite preamble, call the pre-staged compat.canActorUseAction(actor,
  "escape") and skip the escape attempt entirely when it returns false. Never
  add an expected refusal to `rejected` — the precheck makes the attempt only
  when it can actually succeed.
- TURN_TIMEOUT catch: when AUTOCYCLE is on, still advance the tracker
  (await combat.nextTurn() in the catch, after the existing warn/notify), so a
  wedged turn cannot pin the combat.
- Zombie containment: give each runTurn a turn-scoped abort token checked
  between steps; on timeout, fire the abort so the zombie stops at its next
  step boundary and skips recordTrace; keep the duplicate-turn lock registered
  until the zombie promise settles (attach a .finally to it) instead of
  deleting it in finally unconditionally.
- recordTrace rows gain additive fields: `timedOut` (true only for turns
  abandoned by the timeout — emit a row for them so stalls are visible in the
  trace) and `verticalFt` (elevation change this turn; moved stays planar).
  Anything reading `errors` is unchanged.
- Call the pre-staged memory.recordPlanTarget(actor, plan) for every plan with
  a `.target` (attack, move, flee) right where attack plans currently record
  targets (engine.js:275-279) — Agent C implements the function in the same
  integration window; until C lands, guard the call (`if (memory.recordPlanTarget)`)
  so the suite stays green at your commit. State the guard in your report so
  the fix wave can remove it after C merges.
- morale.stateFor (morale.js:47-49) reads the global game.combat for the
  combat id — accept the combat as a parameter (engine passes the same combat
  object it was triggered with) so state stays keyed to the right combat.

Tests (mock-first, resetWorld() per test):
- tests/retreat.test.mjs: (a) a routing actor NOT restrained never attempts
  "escape" (no useAction call, errors column empty); (b) a flee turn zeroes the
  movement budget after a successful hop (single hop, no loop to ACTION_CAP);
  (c) TURN_TIMEOUT under autocycle still calls combat.nextTurn(); (d) a timed
  out turn records a trace row with timedOut:true and the zombie records no
  duplicate row afterwards.
- tests/engine.test.mjs: (a) trace row round/turn come from the combat argument
  even when game.combat diverges/nulls mid-turn; (b) maybeAutomateTurn skips
  (no automation) when combat.round is not finite or turn is null; (c) a
  plan.target-bearing move plan calls memory.recordPlanTarget.

npm test must be fully green at your final commit (the recordPlanTarget call is
guarded until Agent C merges). Only touch the files listed above; report
files/tests/deviations.
```

### Agent B — F2 + F4: target sanity (scoring + combat membership)

```text
You are Agent B on the melting-pot repo (Foundry VTT combat-AI module).
Owns (absolute — touch nothing else): scripts/targeting.js,
scripts/perception.js, scripts/tuning.js, tests/targeting.test.mjs,
tests/hidden.test.mjs.

Context (verified root causes from a live run):
1. targeting.js:53-55 — alliesEngaging iterates the enemy token's
   engagement.enemies and counts every entry whose actor differs from the
   ENEMY, but Crucible engagement is symmetric: the ACTOR standing next to its
   target is in that set too, so the adjacent enemy is always taxed
   (TUNING.targeting.alliesEngagingPenalty, tuning.js:31) for the most basic
   case in the game. Exclude the acting actor from the count.
2. Social penalties dominate distance: spreadPenalty 15/ally (tuning.js:30) +
   engaging 8/foe vs distancePenalty = distance × distanceWeight × 0.1
   (targeting.js:30) ≈ 0.4/ft. A guardian (finishWeight 10, flankWeight 4 — the
   weakest profile) cannot offset −23…−54, so it picks an unreachable distant
   enemy and never attacks (0 attack plans in 35 live turns). Rebalance so an
   ADJACENT engaged enemy always outranks a distant unengaged one for every
   profile: make social penalties decay with distance (or cap the total social
   penalty at the worst-case melee distance penalty), and halve the engaging
   penalty when the enemy is within melee band of the actor. Put the new
   constants in tuning.js with comments explaining the calibration; keep the
   existing exports/shape (tests read them).
3. perception.js:47-83 builds enemies/allies from canvas.tokens.placeables by
   disposition — a token removed from the combat (but left on the scene) stays
   a valid target, so automated actors shoot non-combatants (3 live turns
   wasted). When game.combat?.started, intersect enemies and allies with the
   set of active (non-defeated) combatant tokenIds. Keep `all` UNFILTERED —
   GM focus-fire on a non-combatant bystander must still work (decision.js
   focus branch). Also skip defeated combatants' tokens from enemies/allies.
4. While in there: engine clears GM focus only for dead/incapacitated tokens —
   that is Agent A's file, so do NOT change it; just note in your report if you
   saw related issues.

Tests:
- tests/targeting.test.mjs: (a) alliesEngaging ignores the acting actor (an
  adjacent enemy engaged ONLY by the actor scores better than one engaged by a
  real ally); (b) profile-matrix case: for each of the four archetypes, an
  adjacent enemy with 2 allies spread on it outranks an unengaged enemy ≥60ft
  away (guardian included); (c) documented calibration: adjacent engaged enemy
  within melee band of the actor beats every distant option.
- tests/hidden.test.mjs (perception describe): a hostile token NOT in
  game.combat.combatants is excluded from snapshot().enemies while still
  present in snapshot().all; a defeated combatant's token likewise. Use the
  pre-staged tests/helpers/mock.mjs makeCombatant(actor, token, {defeated})
  helper to link membership.

npm test fully green. Only touch the files listed above; report
files/tests/deviations.
```

### Agent C — F3 + persistence: movement accounting + target memory

```text
You are Agent C on the melting-pot repo (Foundry VTT combat-AI module).
Owns (absolute — touch nothing else): scripts/movement.js, scripts/memory.js,
scripts/decision.js, tests/movement.test.mjs, tests/memory.test.mjs,
tests/decision.test.mjs.

Context (verified root causes from a live run):
1. movement.js:391-393 books moved = hypot(planarFt, elevDelta) and the engine
   sums it into the trace row — elevation change inflates booked feet ~1.4-2×
   and chases look like they move twice as far as they do. Split the return
   into planar and vertical ({moved: planarFt, verticalFt: elevDelta} — keep
   the `moved` property name so engine keeps working; Agent A adds the
   `verticalFt` trace field on its side). Book ONLY planar movement against
   the stride budget.
2. Minor real leaks to close while there: budgetCells = floor(budget/distance)
   with min 1 (movement.js:354-355) can overshoot the remaining budget by <1
   cell — clamp the final hop; the de-overlap and stand branches (movement.js
   291-304, 309-323) book feet without checking the budget — respect it.
3. decision.js:177-198 — the cross-level branch resolves
   destinationLevelId = null when the level transition carries no levels
   (t.levels empty is legal, compat.js:596) or the target has no levelId, then
   falls into "defend forever". Resolve the destination from the transition's
   own levels (pick the level that is not the actor's current one) or the
   target's level; only defend when there is genuinely nothing to move to.
4. memory.js — implement the pre-declared interface:
   recordPlanTarget(actor, plan) → for plans bearing plan.target, write
   lastTargets + sharedTargets the same way attack plans do today
   (memory.js:35-40, 59-61) so persistenceBonus stabilizes target picks for
   actors that move/chase without attacking (live: a guardian and two chasers
   re-picked targets every step and zigzagged). Agent A calls this from the
   engine for every plan.target-bearing plan (guard the call on its side
   until your merge — coordinate nothing, just implement the export with
   exactly this name and signature).

Tests:
- tests/movement.test.mjs: (a) a hop with elevation change books planar feet
  against the budget and reports verticalFt separately; (b) total booked feet
  never exceeds the stride budget; (c) the final hop clamps to remaining
  budget.
- tests/memory.test.mjs: recordPlanTarget(actor, {type:"move", target})
  writes lastTargets/sharedTargets identically to the attack-plan path.
- tests/decision.test.mjs: (a) a cross-level target with an empty-levels
  transition produces a move plan with a resolved destinationLevelId (not
  defend); (b) persistence: with recordPlanTarget fed a move plan in step 1,
  pickTarget in step 2 (same snapshot candidates) returns the same target.

npm test fully green. Only touch the files listed above; report
files/tests/deviations.
```

## Phase 2 — review swarm (read-only) `- [ ]`

- [ ] R1 engine correctness — Hunt: abort-token races (zombie between final step and recordTrace), lock held past settle, autocycle advance in catch double-firing with combatRound triggers, budget zeroing changing flee distance semantics, morale combat param thread-through.
- [ ] R2 scoring/balance — Hunt: B's calibration vs the four profiles × {adjacent-engaged, adjacent-spread, distant-unengaged, grudge-holder} matrix; tuning comment accuracy; regression tests covering the matrix; no adjacent-target starvation left.
- [ ] R3 system fidelity — Hunt: compat seam matches vendored Crucible 0.10.2 (`HOOKS.escape.canUse`, restrained effects shape, stopMovement existence in v14 TokenDocument, move() return shapes incl. object-with-completed).
- [ ] R4 test quality — Hunt: every fix has a fails-without test (stash check evidence), mock helpers used correctly, no over-mocking that hides the bug.
- [ ] R5 runbook/trace consumers — Hunt: trace row shape changes (timedOut, verticalFt) backward compatible for the JSONL analysis flow; PLAN runbook checkboxes consistent; ROADMAP doc plan accurate.

Triage: P0/P1 → fix wave; P2 → briefs or ROADMAP known-issues.

## Phase 3 — fix wave `- [ ]`

- [ ] One agent per file cluster (temporary ownership assigned at triage); every fix lands with a failing-without regression test; sequential merges with `npm test` gates.
- [ ] Remove Agent A's temporary `recordPlanTarget` guard once C is merged.
- [ ] Commit: `Review fixes: retreat, targeting, movement accounting (v0.18.2)`.

## Phase 4 — acceptance `- [ ]`

- [ ] R6 acceptance reviewer over `git diff <baseline>..HEAD`, verdict per fix: pass / fix-first.
- [ ] Ember world cleanup (orchestrator, browser console): delete the 6 test tokens on Golden Flats; unset melting-pot flags on Baradom, Silver Beam Sentinel, Avwynn Taol, Shimz Shimring, Juvenile Garganthus, Pallid Drake; unequip+delete the Longbows on Avwynn Taol and Shimz Shimring; restore settings (turnDelay 900, lethalGuard on, pauseOnError on, autocycle off, debug off); re-activate Helkas.
- [ ] Live E2E re-run (same 3v3, same personalities/settings, autocycle on). PASS = all of: ≥15 rounds; zero `⚠ escape` rows; zero stalls needing manual tracker advance; guardian forms attack plans and deals damage when engaged; no targeting of non-combatant tokens; combat reaches the debrief without GM intervention; a fresh low-nerve combatant routing mid-fight does not stall the tracker.
- [ ] Fallback (world unavailable): headless mock suite reproducing the three trace scenarios (routing-unrestrained, guardian-adjacent, removed-combatant) as an integration test — document the substitution here.
- [ ] Docs sync: ROADMAP "Live-run fixes (0.18.2)" section (F1-F5, one line each, shipped glyph); README version header; `module.json` → 0.18.2.
- [ ] Final commit: `Live-run fixes: rout stall, guardian passivity, ghost targets, movement accounting (v0.18.2)`.

## Risk register

| Risk | Mitigation |
|---|---|
| Move watchdog clips legitimate long moves | 15s budget; resolves "blocked" (budget zeroed), never an error; abort token checks only between steps |
| Tuning rebalance overcorrects (guardians hyper-aggressive) | R2 matrix review; constants documented; regression matrix covers all four profiles |
| Perception filter breaks focus-fire on bystanders | `all` stays unfiltered; focus branch precedence preserved |
| Cross-agent call breaks at A's commit | recordPlanTarget guarded until C merges; removed in fix wave |
| E2E acceptance flaky (live world) | scripted scenario from today's runbook; documented fallback integration suite |

## Resume protocol

Cold start: read this file, `git log --oneline -5`, `npm test`. Work continues from the first unticked checkbox. Never re-own a file assigned above.
