/**
 * Regression tests for Critical Crucible 0.11.3 compatibility & multi-client safety fixes:
 *   #36 regionThreats() on Foundry v14 EmbeddedCollection (Map-backed .size, no .length)
 *   #37 spellActions() bound iconic spells, blank inflection, healing/rallying tags, dedup
 *   #38 reaction.js counterspell + flags.crucible.targets {actor, token} UUID extraction
 *   #42 morale.js & debrief.js GM-only guards, PC opt-in guard, SETTINGS.MORALE guard, HTML escaping
 */
import "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";
import {
  makeActor, makeToken, makeCombat, makeCombatant, makeSpell,
  installMockSpellAction, resetWorld, setSetting, nextId, canvasState, TOKEN_DISPOSITIONS
} from "./helpers/mock.mjs";

import * as compat from "../scripts/compat.js";
import {registerReactionHooks} from "../scripts/reaction.js";
import {registerMoraleHooks} from "../scripts/morale.js";
import {registerAttributionHooks} from "../scripts/attribution.js";
import {registerDebriefHooks} from "../scripts/debrief.js";

const MODULE_ID = "melting-pot";
const settle = (ms) => new Promise(r => setTimeout(r, ms));
const foe = (name, opts = {}) => makeActor({name, disposition: TOKEN_DISPOSITIONS.FRIENDLY, ...opts});
const friend = (name, opts = {}) => makeActor({name, ...opts});

registerReactionHooks();
registerMoraleHooks();
registerAttributionHooks();
registerDebriefHooks();

beforeEach(() => {
  resetWorld();
  game.user.isGM = true;
  game.users = [{id: "gm1", isGM: true, active: true}];
});

/* -------------------------------------------- */
/*  #36 regionThreats on EmbeddedCollection     */
/* -------------------------------------------- */

describe("#36 regionThreats on Foundry EmbeddedCollection", () => {
  test("detects spell & hazard threats when canvas.scene.regions is a Map/Collection (no .length)", () => {
    const caster = makeActor({name: "Pyromancer"});
    makeToken(caster, {x: 1000, y: 1000});
    const spellUuid = nextId("rgn");
    const hazardUuid = nextId("rgn");
    caster.effects = [{name: "Flame Aura", system: {regions: new Set([spellUuid])}}];

    // Simulate Foundry v14 EmbeddedCollection (Map subclass: iterable values, .size, .length === undefined)
    const coll = new Map([
      ["r1", {uuid: spellUuid, name: "Flame Zone", shapes: [{type: "circle", x: 1000, y: 1000, radius: 60}], behaviors: new Set()}],
      ["r2", {uuid: hazardUuid, name: "Spike Pit", shapes: [{type: "rectangle", x: 200, y: 200, width: 40, height: 40}], behaviors: new Set([{type: "crucible.hazard", name: "Spikes"}])}]
    ]);
    const embeddedCollection = {
      size: coll.size,
      [Symbol.iterator]: () => coll.values()
    };
    assert.equal(embeddedCollection.length, undefined);
    canvasState.scene.regions = embeddedCollection;

    const threats = compat.regionThreats();
    assert.equal(threats.length, 2);
    assert.equal(threats[0].name, "Flame Zone");
    assert.equal(threats[1].name, "Spike Pit");
  });

  test("returns [] for an empty EmbeddedCollection", () => {
    canvasState.scene.regions = {size: 0, [Symbol.iterator]: () => [][Symbol.iterator]()};
    assert.deepEqual(compat.regionThreats(), []);
  });
});

/* -------------------------------------------- */
/*  #37 spellActions Crucible 0.11.3 iconic     */
/* -------------------------------------------- */

describe("#37 spellActions Crucible 0.11.3 iconic spell handling", () => {
  test("reuses iconic spell actions already bound on actor.actions without duplicating or overwriting id", () => {
    installMockSpellAction();
    const boundHeal = {
      id: "mendWounds",
      name: "Mend Wounds",
      isIconic: true,
      tags: new Set(["spell", "iconicSpell", "healing"]),
      cost: {action: 3, focus: 1},
      target: {type: "single"},
      usage: {isAttack: false, restoration: true}
    };
    const spellItem = makeSpell({name: "Mend Wounds", rune: "life", gesture: "touch", inflection: ""});
    spellItem.system.actions[0].id = "mendWounds";

    const cleric = friend("Cleric", {spells: [spellItem]});
    cleric.actions = {mendWounds: boundHeal};

    const list = compat.spellActions(cleric);
    assert.equal(list.length, 1, "must not create a synthetic duplicate alongside bound iconic action");
    assert.equal(list[0], boundHeal, "must return the real bound action instance");
    assert.equal(list[0].id, "mendWounds", "must preserve the iconic action's real hook ID");
    assert.equal(list[0].mpKind, "heal", "must classify healing-tagged iconic spell as heal");
  });

  test("normalizes 'none' inflection to '' and passes parent when synthesizing unbound spells", () => {
    const received = [];
    class StrictSpellAction {
      static COMPOSITION_STATES = {NONE: 0, COMPOSING: 1, COMPOSED: 2};
      constructor(data, options) {
        if ( data.inflection === "none" ) throw new Error("DataModelValidationError: 'none' is not a valid inflection");
        received.push({data, options});
        Object.assign(this, data);
      }
    }
    game.system.api = {models: {CrucibleSpellAction: StrictSpellAction}};

    const spellItem = makeSpell({name: "Firebolt", rune: "fire", gesture: "bolt", inflection: "none", target: {type: "single"}});
    spellItem.system.actions[0].tags = ["spell", "healing"];
    const mage = friend("Mage", {spells: [spellItem]});
    mage.actions = {};

    const list = compat.spellActions(mage);
    assert.equal(list.length, 1);
    assert.equal(received[0].data.inflection, "", "must pass blank string instead of 'none'");
    assert.equal(received[0].options.parent, spellItem.system, "must pass spell.system as parent");
    assert.equal(list[0].mpKind, "heal", "must recognize 'healing' tag on synthesized spell");
  });

  test("excludes unknown iconic spells (isKnown: false) and reaction/counterspell actions from spellActions()", () => {
    const unknownSpell = {
      id: "secretFire",
      isIconic: true,
      tags: new Set(["spell", "iconicSpell"]),
      item: {type: "spell", system: {isKnown: false}},
      usage: {isAttack: true}
    };
    const counterspell = {
      id: "counterspell",
      tags: new Set(["spell", "reaction"]),
      usage: {hasDice: true}
    };
    const mage = friend("Mage");
    mage.actions = {secretFire: unknownSpell, counterspell};
    assert.deepEqual(compat.spellActions(mage), []);
  });
});

/* -------------------------------------------- */
/*  #38 reaction.js counterspell + 0.11.3 UUIDs */
/* -------------------------------------------- */

describe("#38 reaction.js Crucible 0.11.3 counterspell & serialized targets", () => {
  test("triggers counterspell when flags.crucible.targets uses {actor, token} UUID entries", async () => {
    setSetting("enable", true);
    const mage = foe("EnemyMage");
    const mageTok = makeToken(mage, {x: 1200, y: 1000});
    const defender = friend("Archmage", {ap: [6, 6], flags: {auto: true}});
    defender.actions = {counterspell: {id: "counterspell", cost: {action: 0}, usage: {}}};
    const defTok = makeToken(defender, {x: 1000, y: 1000});
    defTok.uuid = `Scene.s1.Token.${defTok.id}`;

    const used = [];
    defender.useAction = async (id) => { used.push(id); return {id: "m1"}; };

    const combat = makeCombat([makeCombatant(mage, mageTok), makeCombatant(defender, defTok)]);
    game.combat = combat;

    // Crucible 0.11.3 serializeUsage() shape: flags.crucible.targets = [{actor: uuid, token: uuid}]
    Hooks.callAll("createChatMessage", {
      speaker: {token: mageTok.id, actor: mage.id},
      flags: {
        crucible: {
          action: {id: "spell.fire.bolt.none", tags: ["spell"]},
          targets: [{actor: defender.uuid, token: defTok.uuid}]
        }
      },
      rolls: []
    });
    await settle(25);
    assert.deepEqual(used, ["counterspell"]);
  });

  test("counterspell messages never recursively trigger another reaction", async () => {
    setSetting("enable", true);
    const mage = foe("EnemyMage");
    const mageTok = makeToken(mage, {x: 1200, y: 1000});
    const defender = friend("Archmage", {ap: [6, 6], flags: {auto: true}});
    defender.actions = {counterspell: {id: "counterspell", cost: {action: 0}, usage: {}}};
    const defTok = makeToken(defender, {x: 1000, y: 1000});

    const used = [];
    defender.useAction = async (id) => { used.push(id); return {id: "m1"}; };

    const combat = makeCombat([makeCombatant(mage, mageTok), makeCombatant(defender, defTok)]);
    game.combat = combat;

    Hooks.callAll("createChatMessage", {
      speaker: {token: mageTok.id, actor: mage.id},
      flags: {
        crucible: {
          action: {id: "counterspell", tags: ["spell"]},
          targets: [{actor: defender.uuid, token: null}]
        }
      },
      rolls: []
    });
    await settle(25);
    assert.deepEqual(used, []);
  });

  test("compat.useAction composes CrucibleCounterspellAction (composition=2) before use({dialog: false})", async () => {
    let usedComposition = null;
    let usedTargets = null;
    const rawCounter = {
      id: "counterspell",
      composition: 0,
      usage: {},
      clone(overrides) {
        return {
          ...this,
          ...overrides,
          usage: {},
          async use() {
            usedComposition = this.composition;
            usedTargets = this.usage.forcedTargets;
            return {id: "cs-msg"};
          }
        };
      }
    };
    const defender = friend("Archmage");
    defender.actions = {counterspell: rawCounter};
    const target = foe("EnemyMage");
    await compat.useAction(defender, "counterspell", {forcedTargets: [target]});
    assert.equal(usedComposition, 2, "must clone with COMPOSITION_STATES.COMPOSED (2)");
    assert.deepEqual(usedTargets, [target]);
  });
});

/* -------------------------------------------- */
/*  #42 Multi-client safety: morale & debrief   */
/* -------------------------------------------- */

describe("#42 multi-client safety in morale.js and debrief.js", () => {
  test("non-GM client never mutates morale flags or posts debrief whispers", async () => {
    const npc = friend("Goblin", {hp: [50, 50], flags: {auto: true}});
    const tok = makeToken(npc, {x: 1000, y: 1000});
    const combat = makeCombat([makeCombatant(npc, tok)]);
    game.combat = combat;
    Hooks.callAll("combatStart", combat);

    // Switch to a player client
    game.user.isGM = false;
    let posted = 0;
    const origCreate = ChatMessage.create;
    ChatMessage.create = async (d) => { posted++; return origCreate(d); };
    try {
      npc.resources.health.value = 30;
      Hooks.callAll("updateActor", npc, {system: {resources: {health: {value: 30}}}});
      await settle(15);
      assert.equal(npc.getFlag(MODULE_ID, "moraleState"), undefined, "player client must not write moraleState");

      Hooks.callAll("deleteCombat", combat);
      await settle(15);
      assert.equal(posted, 0, "player client must not post debrief whisper");
    } finally {
      ChatMessage.create = origCreate;
    }
  });

  test("damage to a non-opted-in PC never writes moraleState or triggers enemyRoutBoost", async () => {
    const pc = foe("HeroPC", {hp: [50, 50]}); // NOT opted in (no flags.auto)
    const orc = friend("Orc", {hp: [50, 50], flags: {auto: true}});
    const combat = makeCombat([
      makeCombatant(pc, makeToken(pc, {x: 1000, y: 1000})),
      makeCombatant(orc, makeToken(orc, {x: 1040, y: 1000}))
    ]);
    game.combat = combat;
    Hooks.callAll("combatStart", combat);
    await orc.setFlag(MODULE_ID, "moraleState", {combatId: combat.id, level: 50, disposition: "steady"});

    // Heavy hit on PC
    pc.resources.health.value = 5;
    Hooks.callAll("updateActor", pc, {system: {resources: {health: {value: 5}}}});
    await settle(15);
    assert.equal(pc.getFlag(MODULE_ID, "moraleState"), undefined, "must not write moraleState on non-opted-in PC");
    assert.equal(orc.getFlag(MODULE_ID, "moraleState").level, 50, "must not boost hostile morale from PC damage");
  });

  test("SETTINGS.MORALE = false prevents morale flag writes on damage", async () => {
    setSetting("morale", false);
    const npc = friend("Goblin", {hp: [50, 50], flags: {auto: true}});
    const combat = makeCombat([makeCombatant(npc, makeToken(npc, {x: 1000, y: 1000}))]);
    game.combat = combat;
    Hooks.callAll("combatStart", combat);

    npc.resources.health.value = 25;
    Hooks.callAll("updateActor", npc, {system: {resources: {health: {value: 25}}}});
    await settle(15);
    assert.equal(npc.getFlag(MODULE_ID, "moraleState"), undefined);
  });

  test("debrief escapes HTML in actor names and ignores unrelated deleted combats", async () => {
    setSetting("debrief", true);
    const attacker = friend("<img src=x onerror=alert(1)>", {hp: [50, 50], flags: {auto: true}});
    const victim = foe("<b>Hero</b>", {hp: [50, 50]});
    const atkTok = makeToken(attacker, {x: 1000, y: 1000});
    const vicTok = makeToken(victim, {x: 1040, y: 1000});
    const combat = makeCombat([
      makeCombatant(attacker, atkTok),
      makeCombatant(victim, vicTok)
    ]);
    game.combat = combat;
    Hooks.callAll("combatStart", combat);
    game.messages.push({
      id: "atk1",
      timestamp: Date.now(),
      speaker: {token: atkTok.id, actor: attacker.id},
      flags: {crucible: {action: {id: "strike"}}}
    });
    victim.resources.health.value = 0;
    victim.system.isDead = true;
    Hooks.callAll("updateActor", victim, {system: {resources: {health: {value: 0}}}});
    await settle(15);

    const messages = [];
    const origCreate = ChatMessage.create;
    ChatMessage.create = async (d) => { messages.push(d); return origCreate(d); };
    try {
      // Deleting a DIFFERENT combat must NOT post or wipe the active combat's debrief
      Hooks.callAll("deleteCombat", {id: "unrelated-combat", round: 1});
      await settle(15);
      assert.equal(messages.length, 0, "unrelated combat deletion must not post active ledger");

      // Deleting the actual combat posts the escaped debrief
      Hooks.callAll("deleteCombat", combat);
      await settle(15);
      assert.equal(messages.length, 1);
      assert.ok(!messages[0].content.includes("<img"), "attacker name must be HTML-escaped");
      assert.ok(messages[0].content.includes("&lt;img"), "attacker name must contain escaped entities");
      assert.ok(!messages[0].content.includes("<b>Hero</b>"), "victim name must be HTML-escaped");
    } finally {
      ChatMessage.create = origCreate;
    }
  });

  test("zero-damage started combat still posts 'No automated damage was dealt.' debrief", async () => {
    setSetting("debrief", true);
    const combat = makeCombat([]);
    game.combat = combat;
    Hooks.callAll("combatStart", combat);
    const messages = [];
    const origCreate = ChatMessage.create;
    ChatMessage.create = async (d) => { messages.push(d); return origCreate(d); };
    try {
      Hooks.callAll("deleteCombat", combat);
      await settle(15);
      assert.equal(messages.length, 1, "zero-damage combat must still post debrief");
      assert.match(messages[0].content, /No automated damage was dealt/);
    } finally {
      ChatMessage.create = origCreate;
    }
  });
});
