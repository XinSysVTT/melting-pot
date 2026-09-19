/** Shared test utilities built on the Foundry mock. */
import {makeActor, makeToken, makeCombat, canvasState, TOKEN_DISPOSITIONS} from "./mock.mjs";

export {makeActor, makeToken, makeCombat, canvasState, TOKEN_DISPOSITIONS};

/** A standard perception-snapshot shape for decision tests. */
export function makeSnapshot(actor, enemies, {allies = [], selfHealthPct = 1, selfToken = null} = {}) {
  const selfDoc = actor.getActiveTokens(true, true)[0]?.document ?? {x: 0, y: 0, name: actor.name};
  return {
    self: selfDoc,
    selfToken,
    selfCell: {col: 0, row: 0},
    selfHealthPct,
    enemies,
    allies
  };
}

/** Standard action registry mocks. */
export function standardActions() {
  return {
    strike: {id: "strike", usage: {isAttack: true, isMelee: true, isRanged: false, hasDice: true}, cost: {action: 3}, range: {maximum: 3}, target: {type: "single"}},
    heavyStrike: {id: "heavyStrike", usage: {isAttack: true, isMelee: true, isRanged: false, hasDice: true}, cost: {action: 4}, range: {maximum: 3}, target: {type: "single"}},
    defend: {id: "defend", usage: {isAttack: false}, cost: {action: 2}, range: {}, target: {type: "self"}},
    escape: {id: "escape", usage: {isAttack: false}, cost: {action: 2}, range: {}, target: {type: "self"}}
  };
}

/** Deploy two actors on the canvas facing each other at a given distance in cells. */
export function deployPair(actorA, actorB, cells) {
  const tokenA = makeToken(actorA, {x: 1000, y: 1000});
  makeToken(actorB, {x: 1000 + cells * canvasState.size, y: 1000});
  return tokenA;
}

/** Reset every module-side cache by re-importing is impossible — instead, use unique ids per test. */
export function freshIds() { /* id counter in mock increments; tests should create fresh actors */ }
