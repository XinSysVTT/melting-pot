/**
 * Melting Pot — controlled randomness (#11).
 *
 * Every choice used to be a deterministic argmax, so identical NPCs acted
 * identically and players could predict them. Near-best options now compete
 * through a softmax whose temperature comes from the world "AI variety" setting
 * scaled by the creature's mind: sharp (high-intellect) minds stay close to the
 * optimum, dull ones wander more. Options far behind the best never get picked.
 * Variety 0 (the default in tests, where the setting is unregistered) is fully
 * deterministic.
 */
import {TUNING} from "./tuning.js";
import {getSetting, SETTINGS} from "./settings.js";

/**
 * Fraction (0–1) of the maximum temperature this actor plays with.
 * @param {CrucibleActor} actor
 */
export function varietyFor(actor) {
  const setting = Number(getSetting(SETTINGS.VARIETY));
  if ( !Number.isFinite(setting) || (setting <= 0) ) return 0;
  const V = TUNING.variety;
  const intellect = actor?.system?.abilities?.intellect?.value;
  let mind = 0.6; // unknown intellect: middling
  if ( Number.isFinite(intellect) ) {
    const sharp = Math.min(Math.max(intellect / V.intellectCap, 0), 1);
    mind = 1 - (sharp * (1 - V.sharpFloor));
  }
  return Math.min(setting, 100) / 100 * mind;
}

/**
 * Pick one of `scored` ({item, score}) — the best when variety is 0, otherwise a
 * softmax draw among options within TUNING.variety.marginScore of the best.
 * @param {{item: any, score: number}[]} scored
 * @param {number} variety   0–1, from varietyFor
 * @param {() => number} [rng]
 * @returns {any|null}
 */
export function chooseVaried(scored, variety = 0, rng = Math.random) {
  if ( !scored?.length ) return null;
  const finite = scored.filter(s => Number.isFinite(s.score));
  if ( !finite.length ) return scored[0].item;
  let best = finite[0];
  for ( const s of finite ) if ( s.score > best.score ) best = s;
  const temperature = TUNING.variety.maxTemperature * variety;
  if ( !(temperature > 0) ) return best.item;
  const pool = finite.filter(s => s.score >= best.score - TUNING.variety.marginScore);
  if ( !pool.length ) return best.item;
  const weights = pool.map(s => Math.exp((s.score - best.score) / temperature));
  const total = weights.reduce((a, w) => a + w, 0);
  if ( !(total > 0) ) return best.item;
  let r = rng() * total;
  for ( let i = 0; i < pool.length; i++ ) {
    r -= weights[i];
    if ( r <= 0 ) return pool[i].item;
  }
  return pool[pool.length - 1].item;
}
