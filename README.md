# Melting Pot — Crucible Combat Automation

A heuristic combat AI for the [Crucible](https://foundryvtt.com/packages/crucible) game system on Foundry Virtual Tabletop (v14).

The GM can opt in **any** combatant — hostile, neutral, or friendly, NPC or PC — and the module plays that combatant's turns from the GM client: positioning, target selection, attacks, and Action Point management.

> **Status: 0.15.x.** Full automated turns: movement, target selection (grudges + team spreading), attacks and spells (heals, buffs, AOE discipline), reactive strikes, morale with wavering/routing, lethal-blow guard, undo snapshots, combat dialogue, a post-combat debrief, condition-aware behavior (prone combatants stand up before fighting, exposed ones hold their ground), level awareness (enemies cross between scene levels by way of stairs and elevators to reach their targets) and elevation engagement (flyers descend, hunters climb — each at what their stride and the terrain allow), behavior-profile inference that shows its confidence and reasons, and GM focus fire (designate one enemy — every AI prioritizes it until cleared). See ROADMAP.md for verified vs deferred.

## Known limitations

- Automated movement requires a square grid; hex/gridless scenes attack in place only.
- Undo restores positions and resource pools — active effects and chat narration from the undone actions remain.
- Undetected (hidden) tokens are ignored by the AI.

## Requirements

| | |
|---|---|
| Foundry VTT | 14.366+ (verified on 14.368) |
| Game system | Crucible 0.10.2+ |

## Usage

1. Open the token controls and click the **robot button** (GM only) to open the Melting Pot panel.
2. Toggle the master switch on. No turns are automated while it is off.
3. Check **Automate** on any combatant you want the AI to play. Optionally pick a behavior profile (Automatic, Brute, Skirmisher, Artillery, Guardian).
4. Start combat. Opted-in combatants act on their own turn.
5. The same per-actor settings (opt-in, profile, nerve, fearless, aggression) are also available on each actor's sheet under the **Melting Pot** tab (GM only).

Safety rails:

- Automation runs only on the GM client and never for a combatant an active player controls.
- Every turn is wrapped in a hard timeout, duplicate-trigger locks, and an "action did not spend AP → abort turn" guard.
- On error the game can auto-pause (enabled by default).
- The master switch is world-scoped and defaults to **off**.

## How it works

```
combat hooks ──► engine (serialized boundary chain, locks, timeout)
                  │
                  ▼
             perception ──► decision ──► executor / movement
             (enemies via the system's own disposition rules,
              actions scored from CrucibleAction cost/range/usage)
```

- **Eligibility**: per-actor flag `flags.melting-pot.auto`.
- **Allegiance**: `CrucibleActor.getDispositionTowards` — the same disposition-based rules the system uses.
- **Actions**: the actor's prepared `CrucibleAction` registry (`actor.actions`), filtered by `usage.isAttack`, affordability against `actor.resources.action/focus/heroism`.
- **Execution**: `actor.useAction(actionId, {dialog: false})` with targets injected via `action.usage.forcedTargets` — the system's own programmatic-targeting mechanism. Crucible applies costs and effects only when the action's chat message is **confirmed**, so the executor confirms each message it creates via `CrucibleAction.confirmMessage`.
- **Pause interplay**: the engine never acts while the game is paused (Foundry's "auto-pause on combat start" therefore delays the first automated turn until the GM unpauses — by design).
- **Movement**: physical reposition via v14 `TokenDocument#move` (pathfinding), budgeted at 6 strides × actor stride length per turn. Crucible's own `move` action is *not* invoked in the MVP — revisit once its no-dialog behavior is well understood.
- **Profiles**: Brute (close and crush), Skirmisher (finish and reposition), Artillery (keep at range), Guardian (defend-heavy). Inference is equipment-based and reports a confidence score with its reasons (panel + debug trace); per-actor override lives on the actor.

All Crucible API calls are isolated in [`scripts/compat.js`](scripts/compat.js) because Crucible is pre-1.0 and its APIs will move.

## Roadmap

Milestones M1–M8 (engagement, morale, spells, conditions, memory, safety, cinematics, bosses) have shipped — see ROADMAP.md. What remains:

- **Summons** — blocked until Crucible ships summon-spell content to test against.
- **Hidden-target last-known positions and AOE threat-zone avoidance** — blocked on system APIs (detection queries, region actor attribution).
- **Per-actor sheet tab and multi-step talent-combo sequences**.
- **Item-based archetype taxonomy** — blocked on system content; equipment-based inference with confidence + reasoning shipped in 0.10.0.

## Repository layout

Reference material kept locally for development is git-ignored: `crucible-master/` (system source), `FoundryVTT-Node-14.368/` (Foundry build), `5e-npc-combat-automation/` (architecture reference only).

## License

MIT — see [LICENSE](LICENSE).
