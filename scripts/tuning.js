/**
 * Melting Pot — tuning constants.
 *
 * Every heuristic weight, threshold, and pacing number in one place. Playtesting
 * adjustments land here; the trace export tells you which knob to turn.
 */

export const TUNING = {
  /* Morale */
  morale: {
    routAt: 15,           // level at/below which a combatant routs
    waverAt: 40,          // level at/below which a combatant stops advancing
    rallyAt: 30,          // routing combatants rally only above this (hysteresis)
    rallyWaverAt: 55,     // wavering combatants steady only above this (hysteresis)
    damageBase: 10,       // flat nerve loss on taking a hit
    damageScale: 25,      // extra loss scaled by the fraction of the pool lost
    allyDeathPenalty: 12,
    outnumberPenalty: 6,
    outnumberRatio: 2,    // enemies >= ratio × (allies + 1) counts as outnumbered
    regenPerRound: 4,
    regenRadius: 30,      // feet — "local" battlefield for outnumbering checks
    // Morale v2 (#9)
    leaderDeathPenalty: 25, // an Important / elite / boss ally falling (replaces allyDeathPenalty)
    enemyDeathBoost: 5,   // an enemy falls
    killBoost: 8,         // extra for the combatant credited with the kill
    enemyRoutBoost: 4,    // an enemy breaks and runs
    healBoost: 6,         // being healed
    leaderAura: 3         // per round with a friendly leader within regenRadius
  },

  /* Targeting */
  targeting: {
    flankWeightDefault: 12,
    grudgeCap: 50,        // max raw grudge points considered
    grudgeScale: 0.3,     // grudge → score multiplier
    persistenceBonus: 25, // keep last turn's target (no flip-flopping)
    // Social penalties (crowding by allies) are denominated in FEET of equivalent
    // distance and converted to score with the same per-foot rate as the distance
    // penalty (targeting.js). House rule calibrated 2026-10-05: the old absolute
    // penalties (15/ally spread + 8/foe engaging against ~0.4 score/ft of distance)
    // dominated distance entirely — a guardian (weakest bonuses) walked past an
    // adjacent enemy to an unreachable one 60+ ft away and never attacked in 35
    // live turns. Denominated in feet, crowding scales with the profile's own
    // distance sensitivity, so an adjacent engaged enemy outranks a distant
    // unengaged one for every archetype.
    spreadFeet: 10,       // per ally who already picked the same target this round ("walk 10 ft to spread out")
    engagedFeet: 6,       // per other foe already engaged with the target
    engagedMeleeFeet: 3,  // engaging tax inside the melee band — being engaged with your attacker is the normal state of melee, not "crowded"
    socialPenaltyCapFeet: 20, // total social tax never exceeds this many equivalent feet, however many allies pile on (≈ a 20 ft chase at the guardian's 0.4 score/ft — 8 score points, deliberately well under the 20 points a real 50 ft chase costs, so distance keeps the louder voice)
    meleeBandFeet: 10,    // "within melee band": engagement radius (5 ft) + typical melee reach (5 ft)
    blindTargetPenalty: 30, // target behind a sight-blocking wall (no clear shot)
    immunePenalty: 100,   // every attack in the pool deals 0 expected damage to this target (#21)
    // Kill / threat awareness (#8)
    killBonus: 20,        // expected turn damage covers the target's remaining health (partial bonus below that)
    killPartialScale: 0.25, // partial kill bonus = killBonus × this × (expected / remaining) — chip damage is mostly finishWeight's job
    threatScale: 0.5,     // score per point of the enemy's threat (best hit + damage dealt)
    threatCap: 40,        // raw threat considered at most
    threatDealtScale: 0.2, // threat per point of damage the enemy has dealt this combat
    healerBonus: 8        // enemies who can heal their side
  },

  /* Movement */
  movement: {
    spacingCells: 1,      // cells within this Chebyshev distance of another creature count as occupied
    meleeRangeFactor: 1.6, // grid distance × this = "in engagement" band for melee fit
    walkPaceBase: 400,    // ms pause after any move (walk-time pacing)
    commitSettleMs: 450,  // wait for Foundry's async doc commit after a partial/blocked move
    walkPacePerFoot: 50,  // extra ms per foot moved
    walkPaceMax: 2500,
    flankBiasCells: 2.5,  // max detour (cells) an approach accepts to stand directly across from an engaged ally (#13)
    // Watchdog raced against TokenDocument#move in compat.moveTokenTo: a workflow
    // wedged at a region checkpoint never resolves (v14 pauses it there), so past
    // this budget the move counts as blocked and the turn ends instead of hanging
    // to the turn timeout. Generous on purpose — it must outlast legitimate long
    // walks (stride × hops × animation) and only catch genuine wedges.
    moveWatchdogMs: 15000
  },

  /* Support casting */
  support: {
    healThreshold: 0.6,   // heal allies/self below this health fraction
    buffHurtThreshold: 0.75, // self-buff when health falls below this
    buffEngagedRadiusCells: 3, // "engaged" for buff purposes
    aoeMinCluster: 2,     // region spells need at least this many enemies in the area
    aoeMaxAllyHits: 0,    // region spells are skipped when more allies than this stand in the area
    aoeDefaultRadius: 15  // feet, when the action doesn't declare a size
  },

  /* Verticality (M9) */
  vertical: {
    crossLevelPenalty: 30,     // target-scoring penalty for an enemy on another level
    transitionArriveCells: 1.5, // how close to a level transition counts as "standing in it"
    meleeVerticalLimit: 4      // ft — beyond this, melee profiles deprioritize the target
  },

  /* Competing behaviors (#12) — decide() picks the highest-scoring proposal */
  behavior: {
    heal: 66,             // + healUrgency × urgency (0 at the heal threshold, 1 at 0 health): always above buff/attack
    healUrgency: 40,
    summon: 68,           // summon allies once per combat (#32): above buff & plain attack, below withdraw/kill shot
    buff: 65,             // self-buff when hurt or engaged (above a plain attack)
    escape: 72,           // break free when restrained (#33): above stand/attack, below withdraw/kill shot
    withdraw: 75,         // tactical withdrawal (above a plain attack, below a kill shot)
    stand: 70,            // stand up from prone (above a plain attack, below a kill shot)
    attack: 60,
    killShot: 30          // added when expected turn damage covers the target's remaining health
  },

  /* Tactical withdrawal (#10) */
  withdraw: {
    healthPct: 0.35,      // steady combatants below this health fraction fall back
    threatFeet: 10,       // ...when an enemy is at least this close
    marginFeet: 10,       // a "behind the line" ally must be this much farther from the enemy than us
    refugeMinFeet: 3      // already this close to the refuge: no further withdrawal
  },

  /* Group tactics (#14) */
  group: {
    groupFinishBonus: 10,   // allies already on a target we can finish together this round
    protectRadiusFeet: 10,  // an enemy this close to a vulnerable ally is "menacing" it
    vulnerableHealthPct: 0.5, // allies below this health count as vulnerable
    chargeLeadFeet: 20,     // a melee charger this far ahead of its lagging allies waits for them
    maxChargeHolds: 1       // waits per combatant per combat (never a standing stalemate)
  },

  /* Controlled randomness (#11) */
  variety: {
    maxTemperature: 6,    // softmax temperature (score points) at 100% variety and the dullest mind
    marginScore: 8,       // only targets within this many points of the best are ever considered
    intellectCap: 10,     // intellect at/above which a mind is fully "sharp" (temperature floor)
    sharpFloor: 0.25      // fraction of the temperature a sharp mind keeps
  },

  /* Hidden-target pursuit (M12) */
  hidden: {
    maxAgeRounds: 3,       // forget a sighting after this many rounds without re-sighting
    arrivalCells: 1,       // within this distance of the last-known cell, search instead of move
    shareAwarenessMin: 12  // passive awareness needed to act on an ALLY's sighting (system base 12)
  }
};
