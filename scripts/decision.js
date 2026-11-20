/**
 * Melting Pot — decision engine.
 *
 * Turns a battlefield snapshot into one plan step: attack, move, flee, or filler.
 * The engine (engine.js) re-invokes this in a loop while Action Points remain.
 *
 * Structure: decide() first assembles a BehaviorContext — every input the tactical
 * layer needs, gathered once — then runs a short, ordered pipeline of pure helpers
 * that each consume the context. Adding a behavior means adding one helper and one
 * pipeline slot, not threading new parameters through the whole chain.
 *
 * Plan shapes:
 *   {type: "attack", actionId, target}              — execute an attack/spell against target
 *   {type: "move", target, profile, reason, desiredRange} — reposition
 *   {type: "move", target, profile, reason: "pursue", goalCell} — hunt a hidden enemy's last-known position
 *   {type: "flee", target, profile, reason: "flee"} — rout: escape + run
 *   {type: "filler", actionId}                      — spend remaining AP defensively
 *   null                                            — end the turn
 */
import * as compat from "./compat.js";
import {pickTarget, killAssessment} from "./targeting.js";
import * as evaluation from "./evaluation.js";
import {varietyFor} from "./variety.js";
import {resolveArchetype} from "./archetypes.js";
import {DISPOSITIONS} from "./morale.js";
import {TUNING} from "./tuning.js";
import {tokenCenter, cellDistance, pointToCell} from "./utils.js";
import {pathCells} from "./movement.js";
import {getSetting, SETTINGS} from "./settings.js";
import {debug} from "./logger.js";

/** Universal actions the MVP deliberately never invokes. */
const UNSUPPORTED = new Set([
  "move", "fall", "search", "rest", "reload", "delay",
  "escape", "reactiveStrike", "counterspell", "throwWeapon", "investiture", "summon"
]);

/** Feet within which a non-ranged attack is considered in range (adjacent-ish). */
function meleeRangeFeet() {
  const {size, distance} = compat.gridInfo();
  return distance * TUNING.movement.meleeRangeFactor;
}

/** Important adversaries and elite/boss ranks fight like bosses. */
function isBossLike(actor) {
  const adv = actor?.system?.advancement;
  return (adv?.important === true) || ["elite", "boss"].includes(adv?.rank);
}

/* -------------------------------------------- */
/*  BehaviorContext                             */
/* -------------------------------------------- */

/**
 * Gather everything the tactical pipeline needs, once, before any scoring runs.
 * @param {CrucibleActor} actor
 * @param {object} snap        perception snapshot
 * @param {object} ctx         {budgetFeet, rejected, morale, memory}
 * @returns {object} behavior context
 */
function buildBehaviorContext(actor, snap, ctx) {
  const ap = compat.actionPoints(actor).value;
  const registryActions = Object.values(compat.actions(actor) ?? {});
  const spells = compat.spellActions(actor);
  // The offensive pool: registry actions (weapons, talents, bound iconic spells) + synthesized spell actions, deduplicated by id
  const seenIds = new Set();
  const allOffensive = [];
  for ( const a of [...registryActions, ...spells] ) {
    if ( !a?.id || seenIds.has(a.id) ) continue;
    seenIds.add(a.id);
    allOffensive.push(a);
  }
  const attackPool = allOffensive.filter(a =>
    compat.isAttackAction(a) && !UNSUPPORTED.has(a.id) && !(ctx.rejected ?? new Set()).has(a.id) && compat.isAffordable(a, actor));
  if ( !attackPool.length && allOffensive.length ) {
    debug("attack pool EMPTY — raw actions:", registryActions.map(a =>
      `${a.id}(atk=${compat.isAttackAction(a)},unsup=${UNSUPPORTED.has(a.id)},afford=${compat.isAffordable(a, actor)})`).join(", "));
  }
  return {
    actor,
    snap,
    profile: resolveArchetype(actor, spells),
    ap,
    budgetFeet: ctx.budgetFeet ?? 0,
    rejected: ctx.rejected ?? new Set(),
    morale: ctx.morale ?? null,
    memory: ctx.memory ?? null,
    enemies: snap.enemies.filter(e => !e.incapacitated),
    allies: snap.allies ?? [],
    hidden: snap.hidden ?? [],
    searched: ctx.searched ?? false,
    selfHealthPct: snap.selfHealthPct,
    isBoss: isBossLike(actor),
    prone: compat.hasStatus(actor, "prone"),
    exposed: compat.hasStatus(actor, "exposed"),
    restrained: compat.hasStatus(actor, "restrained"),
    spells,
    attackPool
  };
}

/* -------------------------------------------- */
/*  Pipeline                                    */
/* -------------------------------------------- */

/**
 * Decide the next step of the turn.
 * @param {CrucibleActor} actor
 * @param {object} snap        perception snapshot
 * @param {object} ctx         {budgetFeet, rejected, morale, memory}
 * @returns {object|null} plan
 */
export function decide(actor, snap, ctx) {
  const b = buildBehaviorContext(actor, snap, ctx);
  debug("decide:", actor.name,
    `AP=${b.ap} budget=${b.budgetFeet}ft enemies=${b.enemies.length} pool=${b.attackPool.length}`,
    b.attackPool.map(a => a.id).join(",") || "(none)",
    b.prone ? "PRONE" : "", b.exposed ? "EXPOSED" : "");

  // 1. Routing overrides everything: drop it all and run from the nearest threat.
  //    A cornered router (its flee found nowhere to go this turn) fights back
  //    like a wavering combatant instead: attacks in reach, never advances (#9).
  const cornered = (b.morale?.disposition === DISPOSITIONS.ROUTING) && (ctx.cornered === true);
  if ( (b.morale?.disposition === DISPOSITIONS.ROUTING) && !cornered ) {
    const nearest = b.enemies.slice().sort((a, b2) => a.distanceFeet - b2.distanceFeet)[0];
    if ( nearest ) {
      debug("decision: routing — flee");
      return {type: "flee", target: nearest, profile: b.profile, reason: "flee"};
    }
    // nobody left to fear — fall through to normal behavior
  }

  // 1.5 GM focus fire: a designated target overrides scoring entirely — including
  //     the empty-field check, since a focused bystander may not be a disposition
  //     enemy at all. Every physical rule still applies to a focused target (LOS,
  //     levels, reach): "as needed" means the AI paths to it, not that walls stop
  //     mattering.
  let focusTarget = null;
  if ( ctx.focus?.tokenId ) {
    const entry = (snap.all ?? []).find(e => e.tokenDocument?.id === ctx.focus.tokenId);
    if ( entry && !entry.incapacitated ) {
      focusTarget = entry;
      debug("decision: focus target", entry.actor.name, "(GM designation)");
    } else if ( entry ) {
      debug("decision: focus target is down — falling back to normal targeting");
    } else {
      debug("decision: focus target not perceivable — falling back to normal targeting");
    }
  }

  // 2. Nobody visible to fight: hunt a hidden enemy's last-known position, or hold
  //    defensively. A GM-focused target that is hidden counts too — the designation
  //    overrides score; pursuit is what makes it actionable.
  if ( !b.enemies.length && !focusTarget ) {
    if ( getSetting(SETTINGS.HIDDEN_PURSUIT) ) {
      const hunt = pursuitPlan(b, ctx.focus?.tokenId ?? null);
      if ( hunt ) return hunt;
    }
    return fillerPlan(b);
  }

  // 3. Target: the GM's designation, otherwise scored selection
  const target = focusTarget ?? pickTarget(b.enemies, b.profile, {
    preferRanged: b.profile.prefersRanged,
    selfToken: snap.selfToken,
    memory: b.memory,
    actorId: compat.actorKey(b.actor),
    attackPool: b.attackPool,
    ap: b.ap,
    allies: b.allies,
    variety: varietyFor(b.actor)
  });
  if ( !target ) return fillerPlan(b);

  // 4. Competing behaviors (#12). Support casting, tactical withdrawal, standing
  //    up and attacking each PROPOSE a plan with a score; the best one wins. The
  //    scores (TUNING.behavior) keep the old priority order as the default —
  //    support before offense, standing before swinging prone — but real
  //    trade-offs now resolve by value: a kill shot beats falling back or
  //    standing up, an urgent heal beats a kill shot, a scratch heal does not.
  //    Movement (level transitions, approach, kite) remains the fallback when
  //    nothing here proposes anything.
  const wavering = (b.morale?.disposition === DISPOSITIONS.WAVERING) || cornered;
  const S = TUNING.behavior;
  const candidates = [];

  const support = supportPlan(b);
  if ( support ) candidates.push(support);

  //    Summon spells (#32): conjure allies once per combat per spell when enabled
  const summon = summonPlan(b);
  if ( summon ) candidates.push(summon);

  //    Proactive escape (#33): a restrained combatant tries to break free
  if ( b.restrained && !b.rejected.has("escape") && compat.canActorUseAction(b.actor, "escape") ) {
    const esc = compat.actions(b.actor)?.escape;
    if ( esc && compat.isAffordable(esc, b.actor) ) {
      candidates.push({id: "escape", score: S.escape,
        plan: {type: "attack", actionId: "escape", label: esc.name ?? "Escape", target: null}});
    }
  }

  //    Tactical withdrawal (#10): a steady combatant badly hurt but not broken
  //    falls back toward an allied healer (or behind a better-placed ally) when
  //    an enemy is on top of it, and — with a healer to wait for — holds
  //    rather than pressing back in. Bosses and the fearless never withdraw.
  const withdrawal = withdrawalPlan(b, wavering);
  if ( withdrawal?.plan ) candidates.push({id: "withdraw", plan: withdrawal.plan, score: S.withdraw});
  const holdForHealer = withdrawal?.hold === true;

  //    Prone: any real movement stands you up (the system's own rule for non-crawl
  //    waypoints), and standing beats attacking through the prone bane. Wavering
  //    combatants stay down rather than advance; boxed-in ones produce no movement
  //    and fall through to attacking prone.
  if ( b.prone && !wavering && (b.budgetFeet > 0) ) {
    candidates.push({id: "stand", score: S.stand,
      plan: {type: "move", target, profile: b.profile, reason: "stand", desiredRange: 0}});
  }

  //    Offense: the best attack usable at this distance
  const standoff = b.profile.prefersRanged ? standoffRange(b) : 0;
  const chosen = selectAttack(b, target);
  const tooClose = b.profile.prefersRanged && (target.distanceFeet < standoff * 0.5);
  // A ranged profile crowded inside half its standoff kites first — but when it
  // cannot move (budget spent by the one-hop kite, boxed in, or a turn that
  // started with no movement) it fights from where it stands instead of
  // defending with a valid attack in hand. Crowded, a melee option in reach
  // beats shooting point-blank.
  const canKite = b.budgetFeet > 0;
  if ( chosen && (!tooClose || !canKite) ) {
    const pick = tooClose ? (selectAttack(b, target, {meleeOnly: true}) ?? chosen) : chosen;
    const kill = killAssessment(target, b.attackPool, b.ap);
    const killShot = (kill.potential > 0) && (kill.potential >= kill.remaining);
    candidates.push({id: killShot ? "attack (kill shot)" : "attack", score: S.attack + (killShot ? S.killShot : 0),
      plan: {type: "attack", actionId: pick.id, label: pick.name ?? pick.id, target}});
  }

  if ( candidates.length ) {
    candidates.sort((a, c) => c.score - a.score);
    debug("decision: behaviors", candidates.map(c => `${c.id}=${c.score.toFixed(1)}`).join(", "),
      "→", candidates[0].id, candidates[0].plan.target?.actor?.name ?? "");
    return candidates[0].plan;
  }

  // 5.5 Verticality: the target lives on another LEVEL and nothing in the pool can
  //     reach it from here — head for the nearest level transition that serves the
  //     target's level instead of clawing at the wall beneath them. A mere
  //     ELEVATION difference is not a level change: hovering fliers and
  //     elevation-banded scenes (level ids equal, or both unset) are engaged by
  //     the elevation-aware approach below — hunting stairs for them stranded
  //     whole encounters in defend-forever. Wavering combatants refuse to go
  //     stair-hunting; with no transition available there is nothing sensible
  //     left but to defend.
  const selfLevelId = b.snap.selfLevelId ?? null;
  const targetLevelId = target.levelId ?? null;
  // Genuine level mismatch: the tokens name different levels, or exactly one of
  // them names a level at all. Equal ids (including both unset) with differing
  // elevation never take the stairs — the approach branch climbs or descends.
  const levelMismatch = (targetLevelId !== selfLevelId)
    && ((targetLevelId !== null) || (selfLevelId !== null));
  if ( levelMismatch && !chosen && !wavering ) {
    const selfCenter = tokenCenter(b.snap.self);
    let transition = null;
    let destinationLevelId = null;
    let bestDist = Infinity;
    // An all-serving transition plus a target that names no level: when the
    // target's elevation falls inside the level we already stand on, there is
    // no floor change to hunt — the elevation-aware approach below closes the
    // gap instead of defending.
    let bandsPutTargetOnOurLevel = false;
    const candidates = [];
    for ( const t of compat.levelTransitions() ) {
      // A fixed level list must include the target's level when the target names
      // one; an empty list serves every level (compat.levelTransitions) and is
      // always a candidate.
      if ( t.levels.length && (target.levelId && !t.levels.includes(target.levelId)) ) continue;
      // Resolve where this transition would actually take us: the target's level
      // when it names one; otherwise a served level other than the one we stand
      // on; otherwise — an all-serving transition and a level-less target — the
      // level whose elevation band contains the target's elevation (the mirror
      // case that dead-ended whole encounters in defend-forever: a stairwell
      // that serves everything resolves to nothing without this). A transition
      // that resolves to nothing cannot be used — keep looking instead of
      // dead-ending on the nearest stairs that lead nowhere.
      let resolved;
      if ( target.levelId ) {
        resolved = target.levelId;
      } else if ( t.levels.length ) {
        resolved = t.levels.find(l => (l !== selfLevelId)) ?? null;
      } else {
        resolved = levelIdForElevation(target.elevation);
        if ( resolved && (resolved === selfLevelId) ) bandsPutTargetOnOurLevel = true;
      }
      if ( !resolved || (resolved === selfLevelId) ) continue;
      const d = Math.hypot(t.x - selfCenter.x, t.y - selfCenter.y);
      candidates.push({t, resolved, d});
    }
    // Walking distance, not crow-flies (#15): a stairwell just behind a wall can
    // be far longer to reach than one farther away in the open. BFS path length
    // ranks the candidates; unreachable ones fall behind every reachable one, and
    // when no path resolves at all the straight-line order stands.
    if ( candidates.length > 1 ) {
      const size = compat.gridInfo().size;
      // Memoize transition path lengths per (selfCell, transition) within the round (#24)
      const round = game.combat?.round ?? 0;
      const cache = b.memory
        ? (b.memory._transitionPaths?.round === round
          ? b.memory._transitionPaths.map
          : (b.memory._transitionPaths = {round, map: new Map()}).map)
        : null;
      const cellTag = `${b.snap.selfLevelId ?? ""}:${b.snap.selfCell?.col ?? 0},${b.snap.selfCell?.row ?? 0}`;
      for ( const c of candidates ) {
        const key = `${compat.actorKey(b.actor)}:${cellTag}:${c.t.x},${c.t.y}`;
        if ( cache?.has(key) ) {
          c.path = cache.get(key);
        } else {
          try { c.path = pathCells(b.snap.selfCell, pointToCell({x: c.t.x, y: c.t.y}, size), b.snap.self); }
          catch { c.path = null; }
          cache?.set(key, c.path);
        }
      }
    }
    const anyPath = candidates.some(c => Number.isFinite(c.path));
    candidates.sort((a, c) => anyPath
      ? ((Number.isFinite(a.path) ? a.path : Infinity) - (Number.isFinite(c.path) ? c.path : Infinity)) || (a.d - c.d)
      : (a.d - c.d));
    if ( candidates[0] ) {
      transition = candidates[0].t;
      destinationLevelId = candidates[0].resolved;
      bestDist = candidates[0].d;
    }
    if ( transition && destinationLevelId && (destinationLevelId !== selfLevelId) ) {
      debug("decision: move (seek level transition →", transition.name, ")");
      return {
        type: "move", target, profile: b.profile, reason: "level", desiredRange: 0,
        transition: {...transition, destinationLevelId}
      };
    }
    if ( bandsPutTargetOnOurLevel ) {
      debug("decision: cross-level target is on our own level by elevation — approach");
      // fall through to the elevation-banded approach branch
    } else if ( b.budgetFeet > 0 ) {
      // No transition serves this level mismatch — but if the target sits at a
      // different ELEVATION (a hovering flier over ground hunters, or a hunter
      // beneath a ledge), the elevation-aware approach can still close the gap:
      // flying creatures descend and climbing creatures ascend by their own
      // movement, no stairs required (live Verdant Paths: 46 rounds of mutual
      // pacifism because both sides dead-ended here). Gates on the creature's
      // actual vertical capability: grounded creatures that cannot fly or climb
      // to the target's height will not attempt the elevation change, zeroing
      // their budget and ending in the defend filler.
      const selfElev = Number(compat.getTokenDocument(b.actor)?.elevation ?? 0);
      const targetElev = Number.isFinite(target.elevation) ? target.elevation : null;
      const elevDelta = (targetElev != null) ? (targetElev - selfElev) : null;
      const vAction = (elevDelta != null) ? compat.verticalAction(b.actor, elevDelta) : null;
      if ( vAction ) {
        debug(`decision: cross-level target without transitions — elevation approach (${vAction})`);
        return {
          type: "move", target, profile: b.profile, reason: "attack", desiredRange: 0,
          desiredElevation: targetElev
        };
      }
      debug("decision: cross-level target — creature cannot reach that elevation, defend");
      return fillerPlan(b);
    } else {
      debug("decision: cross-level target with no usable transition and no budget — defend");
      return fillerPlan(b);
    }
  }

  // 6. Reposition: approach, or kite away when an enemy is inside half the standoff.
  //    Wavering combatants refuse to advance; an exposed one holds its ground rather
  //    than pressing in while it is easier to hit (retreat bias).
  const immuneTarget = b.attackPool.length > 0 && b.attackPool.every(a => {
    const ev = evaluation.expectedDamage(a, target.actor);
    return ev && (ev.expected <= 0);
  });
  const advancing = !wavering && !b.exposed && !holdForHealer && !immuneTarget;
  if ( b.budgetFeet > 0 && (tooClose || advancing) ) {
    // Synchronized charge (#14): a melee charger that cannot reach this turn and
    // would arrive far ahead of its lagging allies waits for them once, instead
    // of feeding itself in piecemeal
    if ( !tooClose && chargeHold(b, target) ) {
      debug("decision: holding the charge for lagging allies");
      const hold = fillerPlan(b);
      return hold ? {...hold, chargeHold: true} : null; // defend while waiting (or end the turn)
    }
    debug("decision: move", target.actor.name, `(${tooClose ? "kite" : "approach"}, budget ${b.budgetFeet}ft)`);
    // Approach moves also adjust elevation toward the target — a hovering drake
    // descends to engage, a ground hunter climbs toward an elevated foe. Only
    // request vertical movement when the creature actually has the capability
    // (flying status for descent, climbable surfaces for ascent).
    let desiredElevation = null;
    if ( !tooClose && Number.isFinite(target.elevation) ) {
      const selfElev = Number(compat.getTokenDocument(b.actor)?.elevation ?? 0);
      const elevDelta = target.elevation - selfElev;
      if ( compat.verticalAction(b.actor, elevDelta) ) desiredElevation = target.elevation;
    }
    return {
      type: "move",
      target,
      profile: b.profile,
      reason: tooClose ? "kite" : "attack",
      desiredRange: standoff,
      desiredElevation
    };
  }

  // 7. Nothing left worth doing — defend with what remains, or end the turn.
  //    Log the reason so the GM can diagnose: the fillerPlan path should ideally
  //    be reached only after attacking (AP remaining → defend) or when the token
  //    is truly boxed in.
  if ( !chosen && b.budgetFeet > 0 ) {
    debug("decision: no attack in range AND movement gate blocked (wavering?",
      wavering, "exposed?", b.exposed, ") → falling through to defend.");
  } else if ( !chosen ) {
    debug("decision: no attack in range, 0 budget → defend.");
  }
  return fillerPlan(b);
}

/* -------------------------------------------- */
/*  Pipeline helpers (pure over the context)    */
/* -------------------------------------------- */

/**
 * The scene level whose elevation band contains the given elevation. Bands span
 * [base, next base) upward; the lowest band extends downward without bound and
 * the topmost upward, so every finite elevation resolves to some level. Null
 * when the scene carries no usable level data or the elevation is not finite —
 * nothing nameable, the documented defend fallback. Mirrors the system's level
 * model (compat.changeLevel): canvas.scene.levels is a Map of
 * {id, elevation: {base}}.
 */
function levelIdForElevation(elevation) {
  const levels = [];
  for ( const [key, level] of (canvas?.scene?.levels?.entries?.() ?? []) ) {
    const base = level?.elevation?.base;
    if ( !Number.isFinite(base) ) continue;
    levels.push({id: level.id ?? key, base});
  }
  if ( !levels.length || !Number.isFinite(elevation) ) return null;
  levels.sort((a, b) => a.base - b.base);
  let found = levels[0].id; // below the lowest base still belongs to the ground floor
  for ( const level of levels ) {
    if ( elevation >= level.base ) found = level.id;
    else break;
  }
  return found;
}

/**
 * Hidden-target pursuit (M12): nothing is visible, but memory remembers where a
 * hidden enemy was last seen. Close on that cell, then search it. The hidden
 * token's LIVE position is never consulted — only the remembered cell — so the
 * decision cannot leak where the creature actually is. Sightings recorded by
 * allies count as "heard about it": acting on one takes passive awareness.
 */
function pursuitPlan(b, focusTokenId) {
  const memory = b.memory;
  if ( !memory?.lastKnown || !b.hidden.length ) return null;
  const round = game.combat?.round ?? 0;

  const candidates = [];
  const selfKey = compat.actorKey(b.actor);
  for ( const entry of b.hidden ) {
    const entryKey = compat.actorKey(entry.actor);
    const seen = memory.lastKnown.get(entryKey);
    if ( !seen ) continue; // never seen — nothing to hunt on
    const age = round - seen.round;
    if ( age >= TUNING.hidden.maxAgeRounds ) {
      memory.lastKnown.delete(entryKey); // stale — the trail has gone cold
      continue;
    }
    const focused = !!focusTokenId && (entry.tokenDocument?.id === focusTokenId);
    if ( (entry.disposition !== CONST.TOKEN_DISPOSITIONS.HOSTILE) && !focused ) continue;
    // An ally's report needs the awareness to have overheard it; own sightings are free
    if ( (seen.witness !== selfKey) && !focused ) {
      const passive = compat.awarenessPassive(b.actor);
      if ( (passive != null) && (passive < TUNING.hidden.shareAwarenessMin) ) continue;
    }
    if ( (seen.levelId ?? null) !== (b.snap.selfLevelId ?? null) ) continue; // cross-level pursuit: not yet
    candidates.push({entry, seen, focused, distance: cellDistance(b.snap.selfCell, seen.cell)});
  }
  const chosen = candidates.sort((a, b2) =>
    ((b2.focused ? 1 : 0) - (a.focused ? 1 : 0)) || (a.distance - b2.distance))[0];
  if ( !chosen ) return null;

  debug("decision: hidden pursuit →", chosen.entry.actor.name, "@", JSON.stringify(chosen.seen.cell),
    `(${chosen.distance} cells away, age ${round - chosen.seen.round}${chosen.focused ? ", GM focus" : ""})`);

  // At the last-known cell (or edge-contact for multi-cell footprints on microgrids):
  // search it once per turn, then let the filler defend
  const selfSpan = Math.max(1, Number(b.snap.self?.width) || 1, Number(b.snap.self?.height) || 1);
  const targetSpan = Math.max(1, Number(chosen.entry.tokenDocument?.width) || 1, Number(chosen.entry.tokenDocument?.height) || 1);
  const contactCells = Math.ceil((selfSpan + targetSpan) / 2);
  const arrivalCells = Math.max(TUNING.hidden.arrivalCells, contactCells);
  if ( chosen.distance <= arrivalCells ) {
    if ( b.searched ) return null;
    const search = compat.actions(b.actor)?.search;
    // "search" is in UNSUPPORTED for the offensive pool; hunting invokes it deliberately
    if ( search && !b.rejected.has("search") && (b.ap > 0) && compat.isAffordable(search, b.actor) ) {
      debug("decision: searching the last known position of", chosen.entry.actor.name);
      return {type: "attack", actionId: "search", label: `Searching for ${chosen.entry.actor.name}!`, target: null};
    }
    return null;
  }

  // Otherwise close on the remembered cell — routing, wavering, and exposed combatants hold ground (#46)
  if ( (b.morale?.disposition === DISPOSITIONS.WAVERING)
    || (b.morale?.disposition === DISPOSITIONS.ROUTING)
    || b.exposed || (b.budgetFeet <= 0) ) return null;
  return {
    type: "move",
    target: {actor: chosen.entry.actor, tokenDocument: chosen.entry.tokenDocument},
    profile: b.profile,
    reason: "pursue",
    desiredRange: 0,
    goalCell: chosen.seen.cell
  };
}

/** Does this perceived ally carry a restoration spell? */
function isHealer(entry) {
  try { return compat.spellActions(entry.actor).some(s => compat.spellKind(s) === "heal"); }
  catch { return false; }
}

/**
 * Tactical withdrawal (#10). Returns {plan} to fall back now, {hold: true} to
 * stop advancing while a healer is on the way, or null for normal behavior.
 */
function withdrawalPlan(b, wavering) {
  const W = TUNING.withdraw;
  if ( wavering || b.isBoss || !(b.selfHealthPct < W.healthPct) ) return null;
  if ( b.actor.getFlag?.("melting-pot", "moraleImmune") === true ) return null; // the fearless stand
  if ( !b.enemies.length ) return null;
  const nearest = b.enemies.reduce((m, e) => (e.distanceFeet < m.distanceFeet ? e : m));
  const livingAllies = b.allies.filter(a => !a.incapacitated && (a.actor !== b.actor));
  const healers = livingAllies.filter(isHealer);
  const pressed = nearest.distanceFeet <= W.threatFeet;

  // Refuge: the nearest healer; otherwise the nearest ally standing well behind
  // us relative to the closest enemy (the front line is between it and them)
  let refuge = healers.sort((a, c) => a.distanceFeet - c.distanceFeet)[0] ?? null;
  if ( !refuge && pressed ) {
    refuge = livingAllies.filter(a => {
      if ( !a.tokenDocument || !nearest.tokenDocument ) return false;
      try { return compat.distanceFeet(a.tokenDocument, nearest.tokenDocument) >= nearest.distanceFeet + W.marginFeet; }
      catch { return false; }
    }).sort((a, c) => a.distanceFeet - c.distanceFeet)[0] ?? null;
  }
  if ( !refuge ) return null;
  if ( pressed && (b.budgetFeet > 0) && (refuge.distanceFeet > W.refugeMinFeet) ) {
    debug("decision: withdraw toward", refuge.actor.name, `(${Math.round(b.selfHealthPct * 100)}% health)`);
    return {plan: {
      type: "move", target: refuge, profile: {...b.profile, prefersRanged: false},
      reason: "withdraw", desiredRange: 0
    }};
  }
  return healers.length ? {hold: true} : null;
}

/**
 * Synchronized charge (#14): should this melee combatant wait a turn for allies?
 * Only when it cannot reach the target this turn anyway, no ally is already
 * fighting the target, and some ally lags well behind — at most
 * TUNING.group.maxChargeHolds times per combat so it never becomes a stalemate.
 */
function chargeHold(b, target) {
  const G = TUNING.group;
  if ( b.isBoss || b.profile.prefersRanged || !target.tokenDocument || !b.memory ) return false;
  if ( target.distanceFeet <= b.budgetFeet + meleeRangeFeet() ) return false; // can strike this turn
  const key = compat.actorKey(b.actor);
  if ( (b.memory.chargeHolds?.get(key) ?? 0) >= G.maxChargeHolds ) return false;
  const distTo = (a) => {
    try { return compat.distanceFeet(a.tokenDocument, target.tokenDocument); } catch { return null; }
  };
  const allies = b.allies.filter(a => !a.incapacitated && a.tokenDocument && (a.actor !== b.actor));
  if ( !allies.length ) return false;
  const dists = allies.map(distTo).filter(Number.isFinite);
  if ( dists.some(d => d <= TUNING.targeting.meleeBandFeet) ) return false; // someone is already in the fight
  if ( !dists.some(d => d >= target.distanceFeet + G.chargeLeadFeet) ) return false; // nobody lagging
  // Do NOT mutate chargeHolds here (#23): the engine records it only after the
  // defend filler succeeds (just like buffsUsed), so a rejected defend does not
  // burn the hold and trigger a charge on the very same turn.
  return true;
}

/** Preferred engagement distance in feet for a ranged profile: longest attack reach (spells included). */
function standoffRange(b) {
  let max = 0;
  for ( const w of compat.equippedWeapons(b.actor) ) {
    const r = compat.weaponRangeFeet(w);
    if ( Number.isFinite(r) ) max = Math.max(max, r);
  }
  for ( const sa of b.spells ) {
    if ( !compat.isAttackAction(sa) ) continue;
    const r = sa.range?.maximum;
    if ( Number.isFinite(r) ) max = Math.max(max, r);
  }
  return (max || 30) * b.profile.standoffPct;
}

/**
 * Choose the attack action that best fits the current distance. Only actions usable
 * at the target's current distance are eligible — out-of-range attacks return null so
 * the engine moves first. Melee actions are preferred in engagement, ranged at distance;
 * ties break on higher AP cost (spend big hits while points remain). Bosses and elites
 * favor their Heroism-fueled actions while the resource lasts.
 */
function selectAttack(b, target, {meleeOnly = false} = {}) {
  const melee = meleeRangeFeet();
  // Attack ranges are measured body-edge to body-edge; perception's distanceFeet is
  // center-to-center. A size-4 brute touching a foe sits 4 ft out center-to-center —
  // comparing that against a 2 ft reach made melee permanently out of range. Subtract
  // both footprints' radii.
  const reach = compat.edgeDistanceFeet(target.distanceFeet, target.tokenDocument, b.snap.self);
  // Clamp negative overlap distance to 0 so Math.hypot doesn't turn -12.5 into +12.5 ft (#46)
  const targetRange = Number.isFinite(reach) ? Math.max(reach, 0) : target.distanceFeet;
  // Verticality: melee cannot cross levels at all; every attack measures in 3D,
  // so the vertical delta counts against reach — a target 50 ft overhead is out
  // of melee reach even on the same level id.
  const sameLevel = target.sameLevel !== false;
  const vertical = Math.abs(target.verticalDeltaFt ?? 0);
  const ranked = [];
  for ( const action of b.attackPool ) {
    const isRanged = compat.isRangedAction(action);
    const isMelee = compat.isMeleeAction(action);
    if ( meleeOnly && isRanged ) continue;
    // Line of sight: no shooting (or swinging) through the walls of a house
    if ( target.sightBlocked === true ) continue;
    if ( !isRanged && !sameLevel ) continue; // no melee across levels
    const declaredMax = compat.attackRangeFeet(action, b.actor);
    let maxRange;
    if ( isRanged ) {
      if ( !Number.isFinite(declaredMax) ) continue; // unknown ranged reach: do not gamble
      maxRange = declaredMax;
    } else {
      maxRange = Math.max(melee, Number.isFinite(declaredMax) ? declaredMax : 0);
    }
    const effective = Math.hypot(targetRange, vertical);
    if ( effective > maxRange ) continue;

    // AOE discipline: region spells want a cluster — at least two enemies in the
    // effect area, otherwise the focus cost is wasted on a single victim — and
    // must not catch allies in the blast (friendly fire).
    // Caster-centered shapes (pulse/aura) measure around self (#20); target-centered
    // blasts measure around target and also check if self would be caught in it.
    if ( compat.spellKind(action) === "region" ) {
      const radius = Number.isFinite(action.target?.size) ? action.target.size : TUNING.support.aoeDefaultRadius;
      const tType = action.target?.type;
      const casterCentered = (tType === "pulse") || (tType === "aura");
      const origin = casterCentered ? {tokenDocument: b.snap.self, distanceFeet: 0} : target;
      const near = countWithin(b.enemies, origin, radius);
      if ( near < TUNING.support.aoeMinCluster ) continue;
      let friendly = countWithin(b.allies.filter(a => !a.incapacitated), origin, radius);
      // Only target-centered blasts (not caster-originated cones/fans/rays) can hit self
      if ( (tType === "blast") && (targetRange <= radius) ) friendly += 1;
      if ( friendly > TUNING.support.aoeMaxAllyHits ) {
        debug("decision: AOE", action.id, `skipped — ${friendly} ally(s) in the blast`);
        continue;
      }
    }

    // Zero-EV skip (#21): when Crucible's attack math is computable and shows the
    // attack cannot deal any damage (invulnerable target, or resistance >= max roll),
    // skip it rather than burning AP swinging for 0.
    const ev = evaluation.expectedDamage(action, target.actor);
    if ( ev && (ev.expected <= 0) ) {
      debug("decision: attack", action.id, "skipped — 0 expected damage against", target.actor.name);
      continue;
    }

    let fit = (isMelee && (targetRange <= melee)) ? 2 : isRanged ? 2 : 1;
    if ( b.isBoss && ((action.cost?.heroism ?? 0) > 0) ) fit += 2; // spend Heroism while it lasts
    const damage = estimateDamage(action);
    ranked.push({action, fit, damage: damage ?? -1, cost: compat.actionCost(action).action, ev});
  }
  ranked.sort((a, b2) => (b2.fit - a.fit) || (b2.damage - a.damage) || (b2.cost - a.cost));
  debug("decision: attack ranked", ranked.map(r => `${r.action.id}(${r.fit}/${r.damage})`).join(", "));
  if ( !ranked.length ) return null;

  // Expected value + turn planning (#6, #7): within the best fit tier, when every
  // candidate's expected damage against THIS target is computable (defense,
  // resistance and damage data present), pick the opening action of the best
  // AP sequence — e.g. two 2-AP strikes beat one 4-AP swing that rarely lands,
  // and a damage type the target resists falls behind one it does not. Any
  // unknown keeps the legacy fit/damage/cost order rather than ranking on guesses.
  const tier = ranked.filter(r => r.fit === ranked[0].fit);
  if ( tier.every(r => r.ev) ) {
    const repeatable = ranked
      .filter(r => !evaluation.scarce(r.action))
      .map(r => ({cost: r.cost, value: r.ev?.expected ?? 0}));
    const first = tier.map((r, i) => ({key: i, cost: r.cost, value: r.ev.expected}));
    const best = evaluation.planFirstAction(first, repeatable, b.ap);
    if ( best ) {
      const pick = tier[best.key];
      debug("decision: EV plan", pick.action.id,
        `(pHit ${Math.round(pick.ev.pHit * 100)}%, ev ${pick.ev.expected.toFixed(1)}, turn ${best.total.toFixed(1)})`);
      return pick.action;
    }
  }
  return ranked[0].action;
}

/** Expected damage for an attack action: the resolved damage pool (weapon or
 *  spell item) plus flat bonuses, scaled by multiplier. Null when unknown —
 *  Crucible computes weapon pools from category + wielder at prepare time. */
function estimateDamage(action) {
  const fromWeapon = action?.usage?.weapon?.damage?.base ?? action?.usage?.weapon?.system?.damage?.base;
  const direct = action?.damage?.base;
  const base = Number.isFinite(fromWeapon) ? fromWeapon : (Number.isFinite(direct) ? direct : null);
  if ( base === null ) return null;
  const bonus = action?.usage?.bonuses?.damageBonus ?? 0;
  const mult = action?.usage?.bonuses?.multiplier ?? 1;
  return Math.round((base + bonus) * mult);
}

/**
 * How many perceived combatants stand within `radius` feet of `target` — the
 * AOE footprint test. Measures token-to-token when both documents are known,
 * otherwise approximates from each entry's distance to the acting actor.
 */
function countWithin(entries, target, radius) {
  return entries.filter(e => {
    if ( e === target ) return true;
    if ( target.tokenDocument && e.tokenDocument ) {
      try {
        const d = compat.distanceFeet(target.tokenDocument, e.tokenDocument);
        if ( Number.isFinite(d) ) return d <= radius;
      } catch { /* fall through to the approximation */ }
    }
    return Math.abs(e.distanceFeet - target.distanceFeet) <= radius;
  }).length;
}

/**
 * Feet a restoration spell can reach from the caster: 0 for self-only, the
 * declared range (plus area) for targeted heals, the area radius for
 * caster-centred pulses/auras. Unknown shapes fail open (Infinity) so an
 * unrecognised heal is still attempted rather than silently never cast.
 */
function healReachFeet(heal) {
  const type = heal?.target?.type;
  if ( type === "self" ) return 0;
  const size = Number.isFinite(heal?.target?.size) ? heal.target.size : null;
  const max = heal?.range?.maximum;
  if ( Number.isFinite(max) && (max > 0) ) return max + (size ?? 0);
  if ( (type === "pulse") || (type === "aura") ) return size ?? TUNING.support.aoeDefaultRadius;
  return Infinity;
}

/** End-of-turn filler: defend if affordable, otherwise end the turn. */
function fillerPlan(b) {
  const defend = compat.actions(b.actor)?.defend;
  if ( defend && !b.rejected.has("defend") && (b.ap > 0) && ((b.profile.defendBias ?? 0.3) >= 0.1) && compat.isAffordable(defend, b.actor) ) {
    debug("decision: filler defend");
    return {type: "filler", actionId: "defend", label: defend.name ?? "Defend"};
  }
  debug("decision: end turn (no useful action)");
  return null;
}

/**
 * Support casting: restoration for a wounded ally (or self), then self-buffs.
 * Returns an attack-shaped plan (the executor pipeline is identical) or null.
 * Priority: heal a critical ally → heal self → buff self when hurt or engaged.
 */
function supportPlan(b) {
  if ( !b.spells.length ) return null;

  const healSpells = b.spells.filter(s =>
    (compat.spellKind(s) === "heal") && !b.rejected.has(s.id) && compat.isAffordable(s, b.actor));
  if ( healSpells.length ) {
    const sortedHeals = [...healSpells].sort((a, b2) => (b2.usage?.hasDice ? 1 : 0) - (a.usage?.hasDice ? 1 : 0));
    const candidates = [
      ...b.allies,
      ...(b.selfHealthPct < TUNING.support.healThreshold
        ? [{actor: b.actor, healthPct: b.selfHealthPct, tokenDocument: b.snap.self, distanceFeet: 0, sameLevel: true, sightBlocked: false, verticalDeltaFt: 0}]
        : [])
    ].filter(a => (a.healthPct < TUNING.support.healThreshold) && !a.incapacitated)
     .sort((a, b2) => a.healthPct - b2.healthPct);
    // Try every affordable heal spell in order (don't stop at a self/touch heal when a ranged heal exists, #46)
    for ( const heal of sortedHeals ) {
      const reach = healReachFeet(heal);
      const inReach = (a) => {
        if ( a.actor === b.actor ) return true;
        if ( a.sightBlocked === true ) return false;
        if ( a.sameLevel === false ) return false;
        const edge = compat.edgeDistanceFeet(a.distanceFeet, a.tokenDocument, b.snap.self);
        const d = Number.isFinite(edge) ? Math.max(edge, 0) : a.distanceFeet;
        return Math.hypot(d, Math.abs(a.verticalDeltaFt ?? 0)) <= reach;
      };
      const wounded = candidates.find(inReach);
      if ( wounded ) {
        debug("decision: support heal →", wounded.actor?.name ?? "self", `(${Math.round(wounded.healthPct * 100)}%)`);
        const T = TUNING.support.healThreshold;
        const urgency = Math.min(Math.max((T - wounded.healthPct) / T, 0), 1);
        return {id: "heal", score: TUNING.behavior.heal + (TUNING.behavior.healUrgency * urgency),
          plan: {type: "attack", actionId: heal.id, label: heal.name ?? heal.id, target: wounded, isHeal: true}};
      }
    }
  }

  const selfKey = compat.actorKey(b.actor);
  const buffSpells = b.spells.filter(s => {
    if ( compat.spellKind(s) !== "buff" ) return false;
    if ( b.memory?.buffsUsed?.has(`${selfKey}:${s.id}`) ) return false;
    return !b.rejected.has(s.id) && compat.isAffordable(s, b.actor);
  });
  if ( buffSpells.length ) {
    const engaged = b.enemies.some(e => e.distanceFeet <= (compat.gridInfo().distance * TUNING.support.buffEngagedRadiusCells));
    const hurt = b.selfHealthPct < TUNING.support.buffHurtThreshold;
    if ( engaged || hurt ) {
      const buff = buffSpells[0];
      debug("decision: support buff", buff.id);
      // Marked as spent by the engine only after the cast actually succeeds —
      // marking it here burned the buff for the whole fight on a rejected cast
      return {id: "buff", score: TUNING.behavior.buff,
        plan: {type: "attack", actionId: buff.id, label: buff.name ?? buff.id, target: null}};
    }
  }
  return null;
}

/**
 * Summon casting (#32, M14): cast an affordable summon-classified spell once per
 * combat when SETTINGS.SUMMONS is enabled and enemies are present.
 */
function summonPlan(b) {
  if ( !b.spells.length || (getSetting(SETTINGS.SUMMONS) === false) ) return null;
  const selfKey = compat.actorKey(b.actor);
  const summon = b.spells.find(s =>
    (compat.spellKind(s) === "summon")
    && !b.memory?.buffsUsed?.has(`${selfKey}:${s.id}`)
    && !b.rejected.has(s.id)
    && compat.isAffordable(s, b.actor));
  if ( !summon ) return null;
  debug("decision: summon", summon.id);
  return {id: "summon", score: TUNING.behavior.summon,
    plan: {type: "attack", actionId: summon.id, label: summon.name ?? summon.id, target: null, isSummon: true}};
}
