/**
 * Melting Pot — attack evaluation (expected value).
 *
 * Pure functions that estimate what an attack is worth against a specific target,
 * mirroring Crucible's own resolution:
 *   - the attack roll is 3d8 + ability + skill + enchantment bonuses, with each net
 *     boon/bane shifting the expectation by ~1 (approximation of die upgrades);
 *   - it hits when the total EXCEEDS the defense it targets (Actor#testDefense):
 *     physical defense for weapons, the spell rune's defense (reflex, fortitude,
 *     willpower…) for spells (`usage.defenseType`);
 *   - damage on a hit is CrucibleAction.computeDamage: overflow × multiplier + base
 *     + bonus − resistance, clamped to [0, 2 × pre-mitigation].
 *
 * Every function returns null when the data it needs is missing, so callers can
 * fall back to the legacy heuristics instead of ranking on guesses.
 */

/* -------------------------------------------- */
/*  3d8 distribution                            */
/* -------------------------------------------- */

/** [{sum, p}] for 3d8 — 512 outcomes, computed once. */
const DIST_3D8 = (() => {
  const counts = new Map();
  for ( let a = 1; a <= 8; a++ ) for ( let b = 1; b <= 8; b++ ) for ( let c = 1; c <= 8; c++ ) {
    counts.set(a + b + c, (counts.get(a + b + c) ?? 0) + 1);
  }
  return [...counts.entries()].map(([sum, n]) => ({sum, p: n / 512}));
})();

const num = (v) => (Number.isFinite(v) ? v : 0);

/** Net boons minus banes declared on the action's usage. */
function netBoons(action) {
  const total = (rec) => Object.values(rec ?? {}).reduce((acc, b) => acc + num(b?.number ?? b), 0);
  return total(action?.usage?.boons) - total(action?.usage?.banes);
}

/** Flat bonus added to the 3d8 attack roll. */
export function attackBonus(action) {
  const b = action?.usage?.bonuses ?? {};
  return num(b.ability) + num(b.skill) + num(b.enchantment) + netBoons(action);
}

/** The defense an action tests: its declared special defense, else physical. */
export function defenseTypeOf(action) {
  return action?.usage?.defenseType || "physical";
}

/** The DC the attack must exceed, or null when the target exposes no defenses. */
export function defenseDC(targetActor, defenseType) {
  const d = targetActor?.defenses ?? targetActor?.system?.defenses;
  const s = targetActor?.system?.skills;
  const v = d?.[defenseType]?.total ?? s?.[defenseType]?.passive;
  return Number.isFinite(v) ? v : null;
}

/** Damage type dealt by the action (weapon or spell rune). */
export function damageTypeOf(action) {
  return action?.usage?.weapon?.system?.damageType
    ?? action?.usage?.damageType
    ?? action?.damage?.type
    ?? null;
}

/** Effective resistance of the target to a damage type (negative = vulnerable). */
export function resistanceOf(targetActor, damageType) {
  if ( targetActor?.statuses?.has?.("invulnerable") ) return Infinity;
  if ( !damageType ) return 0;
  const r = (targetActor?.resistances ?? targetActor?.system?.resistances)?.[damageType]?.total;
  return num(r);
}

/** {base, bonus, multiplier} damage components, or null when base is unknown. */
export function damageParts(action) {
  const weaponBase = action?.usage?.weapon?.damage?.base ?? action?.usage?.weapon?.system?.damage?.base;
  const base = Number.isFinite(weaponBase) ? weaponBase : action?.damage?.base;
  if ( !Number.isFinite(base) ) return null;
  return {
    base,
    bonus: num(action?.usage?.bonuses?.damageBonus ?? action?.damage?.bonus),
    multiplier: Number.isFinite(action?.usage?.bonuses?.multiplier) ? action.usage.bonuses.multiplier
      : (Number.isFinite(action?.damage?.multiplier) ? action.damage.multiplier : 1)
  };
}

/**
 * Expected damage of one use of `action` against `targetActor`.
 * @returns {{pHit: number, expected: number, resistance: number}|null}
 */
export function expectedDamage(action, targetActor) {
  const parts = damageParts(action);
  if ( !parts ) return null;
  const dc = defenseDC(targetActor, defenseTypeOf(action));
  if ( dc === null ) return null;
  const resistance = resistanceOf(targetActor, damageTypeOf(action));
  const atk = attackBonus(action);
  let pHit = 0;
  let expected = 0;
  for ( const {sum, p} of DIST_3D8 ) {
    const overflow = sum + atk - dc;
    if ( overflow <= 0 ) continue; // Crucible: the roll must exceed the DC
    pHit += p;
    const pre = (overflow * parts.multiplier) + parts.base + parts.bonus;
    if ( pre <= 0 ) continue;
    const post = Number.isFinite(resistance) ? Math.min(Math.max(pre - resistance, 0), 2 * pre) : 0;
    expected += p * post;
  }
  return {pHit, expected, resistance};
}

/* -------------------------------------------- */
/*  Turn-level AP planning                      */
/* -------------------------------------------- */

/**
 * Best total value achievable with `ap` Action Points from repeatable options
 * (unbounded knapsack). Options with a zero/unknown AP cost are ignored —
 * repeating them would be free and unbounded.
 * @param {{cost: number, value: number}[]} options
 * @param {number} ap
 * @returns {number[]} table[k] = best value spending at most k AP
 */
export function sequenceTable(options, ap) {
  const max = Math.max(0, Math.floor(num(ap)));
  const table = new Array(max + 1).fill(0);
  const usable = options.filter(o => Number.isFinite(o.cost) && (o.cost >= 1) && Number.isFinite(o.value) && (o.value > 0));
  for ( let k = 1; k <= max; k++ ) {
    let best = table[k - 1];
    for ( const o of usable ) {
      if ( o.cost <= k ) best = Math.max(best, o.value + table[k - o.cost]);
    }
    table[k] = best;
  }
  return table;
}

/**
 * Choose the first action of the best AP sequence.
 * `first` candidates may consume scarce resources (focus, heroism) and are used
 * once; `repeatable` candidates (AP-only) fill the remaining AP.
 * @param {{key: any, cost: number, value: number}[]} first
 * @param {{cost: number, value: number}[]} repeatable
 * @param {number} ap
 * @returns {{key: any, total: number}|null}
 */
export function planFirstAction(first, repeatable, ap) {
  const table = sequenceTable(repeatable, ap);
  let best = null;
  for ( const c of first ) {
    if ( !Number.isFinite(c.cost) || (c.cost > ap) ) continue;
    const rest = table[Math.max(0, Math.floor(ap - c.cost))] ?? 0;
    const total = num(c.value) + rest;
    if ( !best || (total > best.total + 1e-9) ) best = {key: c.key, total};
  }
  return best;
}

/** Expected damage this actor can deliver to the target over the AP it has left. */
export function turnDamagePotential(attackPool, targetActor, ap, costOf) {
  const options = [];
  for ( const a of attackPool ) {
    const ev = expectedDamage(a, targetActor);
    if ( !ev ) continue;
    options.push({cost: costOf(a), value: ev.expected, scarce: scarce(a)});
  }
  if ( !options.length ) return null;
  const repeatable = options.filter(o => !o.scarce);
  const best = planFirstAction(options.map((o, i) => ({...o, key: i})), repeatable, ap);
  return best?.total ?? 0;
}

/** Does the action spend a scarce resource (focus, heroism) beyond Action Points? */
export function scarce(action) {
  return (num(action?.cost?.focus) > 0) || (num(action?.cost?.heroism) > 0);
}
