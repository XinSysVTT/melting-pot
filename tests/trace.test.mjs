/** Tests for the AI trace ring buffer: the traceBuffer setting is honored (it was
 *  registered-but-never-read until 0.18.2, silently truncating long fights) and
 *  summary() surfaces vertical movement and timeout markers. */
import "./helpers/mock.mjs";
import {setSetting, resetSettings, resetWorld} from "./helpers/mock.mjs";
import {test, describe, beforeEach} from "node:test";
import assert from "node:assert/strict";

import * as trace from "../scripts/trace.js";

function row(overrides = {}) {
  return {combatId: "cbt", round: 1, turn: 0, actorId: "a", actor: "A",
    disposition: "steady", target: null, actions: 1, feet: 0, verticalFt: 0, errors: "", ...overrides};
}

describe("trace buffer", () => {
  beforeEach(() => {
    resetWorld();
    resetSettings();
    trace.clear();
  });

  test("traceBuffer setting caps the ring (was registered-but-never-read)", () => {
    setSetting("traceBuffer", 50);
    for (let i = 0; i < 60; i++) trace.recordTurn(row({turn: i}));
    assert.equal(trace.last(2000).length, 50);
    // the OLDEST rows were evicted, the newest kept
    assert.equal(trace.last(1)[0].turn, 59);
  });

  test("default buffer holds 200 turns", () => {
    for (let i = 0; i < 210; i++) trace.recordTurn(row({turn: i}));
    assert.equal(trace.last(2000).length, 200);
    assert.equal(trace.last(1)[0].turn, 209);
  });

  test("traceBuffer below the registered minimum (50) falls back to 200", () => {
    setSetting("traceBuffer", 10);
    for (let i = 0; i < 210; i++) trace.recordTurn(row({turn: i}));
    assert.equal(trace.last(2000).length, 200);
  });

  test("summary() marks vertical movement and timed-out rows", () => {
    trace.recordTurn(row({actor: "Flyer", feet: 0, verticalFt: 20}));
    trace.recordTurn(row({actor: "Stuck", timedOut: true, actions: 0}));
    const lines = trace.summary(2);
    assert.match(lines[0], /\+20 ft vertical/);
    assert.match(lines[1], /⏱ TIMED OUT/);
  });
});
