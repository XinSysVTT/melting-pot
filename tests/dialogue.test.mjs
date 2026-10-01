/** Tests for combat dialogue: the master frequency gate and per-turn anti-spam. */
import "./helpers/mock.mjs";
import {test, describe} from "node:test";
import assert from "node:assert/strict";
import {makeActor, makeToken, setSetting} from "./helpers/mock.mjs";

import {say, frequency, newTurn} from "../scripts/dialogue.js";

/** Run fn with Math.random pinned and a spy on the speech bubbles. */
function withRandom(value, fn) {
  const calls = [];
  const origRandom = Math.random;
  const origSay = canvas.hud.bubbles.say;
  Math.random = () => value;
  canvas.hud.bubbles.say = async (placeable, line) => calls.push(line);
  try {
    fn(calls);
  } finally {
    Math.random = origRandom;
    canvas.hud.bubbles.say = origSay;
  }
}

describe("dialogue: frequency()", () => {
  test("the setting maps 0–100 to a 0–1 multiplier, clamped", () => {
    setSetting("dialogueFreq", 100);
    assert.equal(frequency(), 1);
    setSetting("dialogueFreq", 50);
    assert.equal(frequency(), 0.5);
    setSetting("dialogueFreq", 0);
    assert.equal(frequency(), 0);
    setSetting("dialogueFreq", 150);
    assert.equal(frequency(), 1);
    setSetting("dialogueFreq", -5);
    assert.equal(frequency(), 0);
  });
});

describe("dialogue: say() gate", () => {
  test("frequency scales the per-context chance", () => {
    const doc = makeToken(makeActor({name: "Chatty"}));
    setSetting("dialogueFreq", 100);
    withRandom(0.5, (calls) => {
      say(doc, "engage", 1.0);
      assert.equal(calls.length, 1, "random 0.5 passes a 1.0 gate");
    });
    newTurn();
    setSetting("dialogueFreq", 50);
    withRandom(0.6, (calls) => {
      say(doc, "engage", 1.0);
      assert.equal(calls.length, 0, "0.6 random fails the 0.5 gate");
    });
    newTurn();
    withRandom(0.4, (calls) => {
      say(doc, "engage", 1.0);
      assert.equal(calls.length, 1, "0.4 random passes the 0.5 gate");
    });
  });

  test("frequency 0 silences everything", () => {
    const doc = makeToken(makeActor({name: "Mute"}));
    setSetting("dialogueFreq", 0);
    withRandom(0.01, (calls) => {
      say(doc, "engage", 1.0);
      assert.equal(calls.length, 0);
    });
  });

  test("one line max per turn, per token", () => {
    const doc = makeToken(makeActor({name: "Once"}));
    setSetting("dialogueFreq", 100);
    withRandom(0.01, (calls) => {
      say(doc, "engage", 1.0);
      say(doc, "hurt", 1.0);
      assert.equal(calls.length, 1);
    });
    newTurn();
    withRandom(0.01, (calls) => {
      say(doc, "hurt", 1.0);
      assert.equal(calls.length, 1, "a new turn allows speaking again");
    });
  });

  test("unknown contexts stay silent", () => {
    const doc = makeToken(makeActor({name: "Confused"}));
    setSetting("dialogueFreq", 100);
    withRandom(0.01, (calls) => {
      say(doc, "nonexistent-context", 1.0);
      assert.equal(calls.length, 0);
    });
  });
});
