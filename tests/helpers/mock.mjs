/**
 * Foundry VTT mock for unit tests.
 * Import this module FIRST in every test file (ES module imports evaluate in
 * declaration order), then import the module under test.
 */
import {resetMemory} from "../../scripts/memory.js";

/* -------------------------------------------- */
/*  Globals                                     */
/* -------------------------------------------- */

export const TOKEN_DISPOSITIONS = {SECRET: -2, HOSTILE: -1, NEUTRAL: 0, FRIENDLY: 1};
export const GRID_TYPES = {SQUARE: 1, GRIDLESS: 0};

globalThis.CONST = {
  TOKEN_DISPOSITIONS,
  GRID_TYPES,
  DEFAULT_TOKEN: "icons/mystery-man.svg"
};

globalThis.foundry = {
  utils: {
    mergeObject: (base, add) => Object.assign(structuredClone(base ?? {}), add),
    deepClone: (v) => structuredClone(v),
    isEmpty: (v) => (v === null) || (v === undefined) || (Object.keys(v ?? {}).length === 0)
  },
  applications: {instances: new Map()}
};

// Minimal slice of Crucible's SYSTEM config used by compat.spellKind
globalThis.SYSTEM = {
  ACTION: {
    TARGET_TYPES: {
      none: {}, self: {}, single: {},
      cone: {region: {shape: "cone"}}, fan: {region: {shape: "cone"}},
      pulse: {region: {shape: "emanation"}}, aura: {region: {shape: "emanation"}},
      blast: {region: {shape: "circle"}}, ray: {region: {shape: "line"}},
      summon: {}
    }
  }
};

// Settings store with module defaults (mirrors scripts/settings.js defaults)
const settingDefaults = {
  "melting-pot.enable": true,
  "melting-pot.turnDelay": 0,
  "melting-pot.turnTimeout": 30000,
  "melting-pot.pauseOnError": true,
  "melting-pot.announceTurns": false,
  "melting-pot.defaultArchetype": "auto",
  "melting-pot.morale": true,
  "melting-pot.actionCap": 10,
  "melting-pot.lethalGuard": true,
  "melting-pot.dialogue": true,
  "melting-pot.dialogueFreq": 100,
  "melting-pot.summons": true,
  "melting-pot.traceBuffer": 200,
  "melting-pot.hiddenPursuit": true,
  "melting-pot.debrief": true,
  "melting-pot.combatEnd": "notify",
  "melting-pot.debug": false
};
const settingOverrides = new Map();

export function setSetting(key, value) { settingOverrides.set(`melting-pot.${key}`, value); }
export function resetSettings() { settingOverrides.clear(); }

globalThis.game = {
  system: {id: "crucible"},
  user: {isGM: true, active: true, name: "Test GM"},
  world: {title: "Test World"},
  settings: {
    get: (module, key) => {
      const full = `${module}.${key}`;
      if ( settingOverrides.has(full) ) return settingOverrides.get(full);
      return settingDefaults[full];
    },
    set: async (module, key, value) => { settingOverrides.set(`${module}.${key}`, value); },
    register: () => {}
  },
  i18n: {format: (k, o) => k, localize: (k) => k},
  combats: [],
  combat: null,
  messages: [],
  users: [],
  modules: new Map([["melting-pot", {id: "melting-pot", active: true, version: "test"}]]),
  actors: null, // set by resetWorld()
  scenes: null
};

globalThis.ui = {notifications: {warn: () => {}, error: () => {}, info: () => {}, success: () => {}}};
globalThis.ChatMessage = {create: async (data) => ({...data, id: "msg" + Math.random()})};
globalThis.Hooks = {
  _events: {},
  on: function(event, fn) { (this._events[event] ??= []).push(fn); },
  callAll: function(event, ...args) { (this._events[event] ?? []).forEach(fn => fn(...args)); },
  events: null,
  once: function(event, fn) { (this._events[event] ??= []).push(fn); }
};
globalThis.Hooks.events = globalThis.Hooks._events;

/* -------------------------------------------- */
/*  Canvas                                      */
/* -------------------------------------------- */

export const canvasState = {
  size: 20,
  distance: 1,
  tokens: []
};

globalThis.canvas = {
  get grid() {
    return {
      type: GRID_TYPES.SQUARE,
      measureDistance: (a, b) => (Math.hypot(a.x - b.x, a.y - b.y) / canvasState.size) * canvasState.distance
    };
  },
  get dimensions() { return {size: canvasState.size, distance: canvasState.distance, width: 4000, height: 3000}; },
  get tokens() {
    return {
      placeables: canvasState.tokens,
      // Core TokensLayer#lookup-style accessor — the engine's focus bookkeeping
      // (canvas.tokens.get(tokenId)) runs against this after every turn.
      get: (id) => canvasState.tokens.find(t => (t.document?.id === id) || (t.id === id)) ?? null
    };
  },
  get scene() { return canvasState.scene; },
  hud: {bubbles: {say: async () => {}}}
};

/* -------------------------------------------- */
/*  Factories                                   */
/* -------------------------------------------- */

let idCounter = 0;
export const nextId = (prefix = "id") => `${prefix}${String(++idCounter).padStart(4, "0")}`;

export function resetWorld() {
  resetStores();
  canvasState.tokens = [];
  canvasState.scene = {
    name: "Test Scene",
    levels: new Map([
      ["lower", {id: "lower", name: "Lower", elevation: {base: 0}}],
      ["upper", {id: "upper", name: "Upper", elevation: {base: 50}}]
    ]),
    regions: []
  };
  game.messages = [];
  game.users = [];
  settingOverrides.clear();
  idCounter = 0;
}

/**
 * Clear every module-global store that is keyed to world state: memory.js's
 * combat store (stale lastTargets/grudges would leak persistence into the next
 * test's first turn) and the game.combat global a previous test left pointing
 * at its own combat. Called from resetWorld() before each test.
 */
export function resetStores() {
  resetMemory();
  game.combat = null;
  game.combats = [];
}

/**
 * A CrucibleActor-shaped mock.
 * @param {object} opts  {id, name, type, disposition, hp, ap, focus, wounds, spells, rank, important, flags, engagement, stride, conditions}
 */
export function makeActor(opts = {}) {
  const {
    name = "Test Actor",
    type = "adversary",
    disposition = TOKEN_DISPOSITIONS.HOSTILE,
    hp = [70, 70],
    ap = [6, 6],
    focus = [5, 5],
    wounds = null,
    heroism = [0, 0],
    spells = [],
    rank = "normal",
    important = false,
    engagement = 5,
    stride = 10,
    conditions = [],
    flags = {},
    actions = {}
  } = opts;
  const actor = {
    id: nextId("act"),
    name,
    type,
    items: [],
    flags: structuredClone(flags),
    statuses: new Set(conditions),
    effects: [],
    resources: {
      action: {value: ap[0], max: ap[1]},
      health: {value: hp[0], max: hp[1]},
      focus: {value: focus[0], max: focus[1]},
      heroism: {value: heroism[0], max: heroism[1]},
      ...(wounds ? {wounds: {value: wounds[0], max: wounds[1]}} : {})
    },
    system: {
      usesReserveResources: !!wounds,
      advancement: {rank, important},
      movement: {engagement, stride, flankingStrength: 1},
      isIncapacitated: false,
      isDead: false,
      grimoire: {iconicSpells: spells, runes: new Map(), gestures: new Map(), inflections: new Map()}
    },
    getFlag(module, key) { return this.flags[key]; },
    setFlag(module, key, value) { this.flags[key] = value; return Promise.resolve(); },
    unsetFlag(module, key) { delete this.flags[key]; return Promise.resolve(); },
    getActiveTokens(linked, document) { return this._tokens ?? []; },
    getDisposition() { return disposition; },
    getDispositionTowards(other) {
      const D = TOKEN_DISPOSITIONS;
      const own = this.getDisposition();
      const theirs = other.getDisposition();
      if ( own === D.HOSTILE ) return (theirs === D.HOSTILE) ? D.FRIENDLY : D.HOSTILE;
      return (theirs === D.HOSTILE) ? D.HOSTILE : D.FRIENDLY;
    },
    canLearnIconicSpell() {},
    testUserPermission() { return false; }
  };
  // Attach spell item shapes into grimoire.iconicSpells + expose actions registry
  actor.actions = actions;
  return actor;
}

/** Attach a token document to an actor (registers it on the canvas).
 *  x/y are the token CENTER, matching Foundry v12+ TokenDocument semantics.
 *  hidden marks the token undetected (perception lists it as a presence only). */
export function makeToken(actor, {x = 1000, y = 1000, name = actor.name, size = 1, hidden = false} = {}) {
  const doc = {
    id: nextId("tok"),
    name,
    actor,
    actorId: actor.id,
    x, y,
    width: size,
    elevation: 0,
    hidden,
    disposition: actor.getDisposition(),
    actorLink: true,
    object: {center: {x, y}, say: async () => {}},
    get center() { return {x: this.x, y: this.y}; },
    update(data) { Object.assign(this, data); return Promise.resolve(this); },
    getDistance(other) { return (Math.hypot(this.x - other.x, this.y - other.y) / canvasState.size) * canvasState.distance; }
  };
  actor._tokens = [...(actor._tokens ?? []), doc];
  canvasState.tokens.push({document: doc, actor, object: doc.object, x, y, name});
  return doc;
}

/** A combatant document linked to a token (models combat membership for
 *  perception/targeting tests — snapshot() intersects enemies with these).
 *  Pass no token to fall back to the actor's first registered token. */
export function makeCombatant(actor, token = null, {defeated = false} = {}) {
  const doc = token ?? actor.getActiveTokens(true, true)[0] ?? null;
  return {
    id: nextId("cmb"),
    name: actor.name,
    actorId: actor.id,
    tokenId: doc?.id ?? null,
    actor,
    token: doc,
    isDefeated: defeated,
    sceneId: canvasState.scene?.id ?? null
  };
}

/** A minimal combat mock. */
export function makeCombat(combatants) {
  const combat = {
    id: nextId("cbt"),
    started: true,
    round: 1,
    turn: 0,
    scene: {updateEmbeddedDocuments: async (type, updates) => updates},
    combatants,
    get current() { return {round: this.round, turn: this.turn}; },
    get combatant() { return this.combatants[this.turn] ?? null; }
  };
  game.combat = combat;
  game.combats = [combat];
  return combat;
}

/** Mock CrucibleSpellAction class for compat.spellActions construction. */
export function installMockSpellAction() {
  class MockSpellAction {
    constructor(data, context = {}) {
      Object.assign(this, data);
      this.actor = context.actor ?? null;
      const isHeal = data.damage?.restoration === true;
      const isSelf = data.target?.type === "self";
      this.usage = {
        isAttack: !isHeal && !isSelf,
        isMelee: !isHeal && !isSelf && !Number.isFinite(data.range?.maximum),
        isRanged: !isHeal && !isSelf && Number.isFinite(data.range?.maximum) && data.range.maximum > 1,
        restoration: isHeal,
        hasDice: !isSelf,
        forcedTargets: undefined
      };
      this.cost = data.cost ?? {action: 0};
      this.range = data.range ?? {};
      this.target = data.target ?? {type: "single"};
    }
  }
  MockSpellAction.COMPOSITION_STATES = {COMPOSED: "composed"};
  game.system.api = {models: {CrucibleSpellAction: MockSpellAction}};
  return MockSpellAction;
}

/** Build a grimoire spell shape the way real spell items look. */
export function makeSpell({name = "Test Spell", rune = "life", gesture = "strike", inflection = "none", damage = null, cost = {action: 3, focus: 1}, range = {}, target = {type: "single"}} = {}) {
  return {
    name,
    system: {
      isKnown: true,
      actions: [{id: name.toLowerCase().replace(/\s/g, ""), name, rune, gesture, inflection, damage, cost, range, target, tags: []}]
    }
  };
}

/** Perception snapshot-shaped enemy entry for direct decision tests. */
export function makeEnemyEntry(actor, {distance = 10, token = null} = {}) {
  const hpMax = actor.resources.health.max || 1;
  return {
    actor,
    tokenDocument: token ?? actor.getActiveTokens(true, true)[0]?.document ?? {x: 0, y: 0, name: actor.name},
    token: token ?? null,
    disposition: TOKEN_DISPOSITIONS.HOSTILE,
    distanceFeet: distance,
    healthPct: actor.resources.health.value / hpMax,
    incapacitated: false,
    cell: {col: Math.floor(distance / 2), row: 0}
  };
}
