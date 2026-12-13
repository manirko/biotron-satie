// Host tests for web/satie-core.js — run: node tests/engine.test.js
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { Calibrator, Mapper, Engine } = require("../web/satie-core.js");
const data = JSON.parse(fs.readFileSync(path.join(__dirname, "../data/pieces.json"), "utf8"));

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("ok   " + name); }
  catch (e) { failed++; console.log("FAIL " + name + "\n     " + e.message); }
}

// Simulated raw Biotron frequency around a baseline of 186 with noise ±1
function rng(seed) { let s = seed >>> 0; return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296); }

// Scenario: 20 s calm, 60 s hand near / touching, 80 s calm again.
function scenario() {
  const r = rng(7), out = [];
  for (let i = 0; i < 1600; i++) {       // 10 Hz, 160 s
    const t = i / 10;
    let f = 186 + (r() - 0.5) * 2;
    let touch = false;
    if (t >= 20 && t < 80) {
      const near = 0.5 + 0.5 * Math.sin(t * 0.9);
      f += near * 40 + (r() - 0.5) * 6;
      if (t > 40 && t < 50) { f += 110; touch = true; }
    }
    out.push({ t, f, touch });
  }
  return out;
}

function run(pieceIndex) {
  const cal = new Calibrator(), map = new Mapper(), eng = new Engine(data, { piece: pieceIndex, seed: 3 });
  const msTick = eng.msPerTick(1);
  let acc = 0;
  const log = [];
  const events = [];
  for (const s of scenario()) {
    const dev = cal.feed(s.f);
    const c = map.update(0.1, dev, 0.5, s.touch);
    eng.set({ mix: c.mix, energy: c.energy, evolve: c.evolve });
    acc += 100 / msTick;
    const n = Math.floor(acc); acc -= n;
    eng.advance(n).forEach(e => events.push(Object.assign({ t: s.t }, e)));
    log.push({ t: s.t, mix: c.mix, evolve: c.evolve, layer: eng.layer, variation: eng.variation });
  }
  return { log, events, eng };
}

const res = run(0);
const at = t => res.log[Math.round(t * 10)];
const voicesIn = (a, b) => new Set(res.events.filter(e => e.t >= a && e.t < b && e.vel > 4).map(e => e.voice));

test("calm start is Solo: only the lead sounds in the first 20 s", () => {
  assert.deepStrictEqual([...voicesIn(4, 20)], ["lead"]);
  assert.strictEqual(at(19).layer, 0);
});
test("hand near grows to Duet then Trio without explanation", () => {
  const firstDuet = res.log.find(l => l.layer >= 1), firstTrio = res.log.find(l => l.layer === 2);
  assert(firstDuet && firstTrio, "never reached Trio");
  assert(firstDuet.t > 20 && firstDuet.t < 32, "Duet at " + firstDuet.t);
  assert(firstTrio.t > firstDuet.t && firstTrio.t < 50, "Trio at " + firstTrio.t);
  for (const v of ["lead", "bass", "inner"]) assert(voicesIn(50, 80).has(v), v + " missing in Trio");
});
test("hand away returns to Solo and the clean score", () => {
  const back = res.log.find(l => l.t > 80 && l.layer === 0);
  assert(back && back.t < 115, "Solo only at " + (back && back.t));
  assert.deepStrictEqual([...voicesIn(140, 160)], ["lead"]);
  assert(at(159).evolve < 0.08, "evolve still " + at(159).evolve.toFixed(2));
});
test("Evolve changes treatment only at section boundaries", () => {
  let prev = res.log[0];
  const eng = new Engine(data, { piece: 0, seed: 3 });
  eng.set({ mix: 1, energy: 0.5, evolve: 1 });
  let last = eng.variation, lastSection = eng.sectionNo;
  for (let i = 0; i < 20000; i++) {
    eng.advance(1);
    if (eng.variation !== last) assert.notStrictEqual(eng.sectionNo, lastSection, "variation changed mid-section");
    last = eng.variation; lastSection = eng.sectionNo;
  }
});
test("Evolve 0 plays every lead note of the score, in order, untouched", () => {
  data.pieces.forEach((p, i) => {
    const eng = new Engine(data, { piece: i, seed: 9 });
    eng.set({ mix: 0, evolve: 0 });
    const ev = eng.advance(p.ticks).filter(e => e.voice === "lead");
    assert.strictEqual(ev.length, p.lead.length, p.title);
    ev.forEach((e, j) => assert.strictEqual(e.note, p.lead[j][2], p.title + " note " + j));
  });
});
test("every event has a positive length and a valid MIDI note/velocity", () => {
  const eng = new Engine(data, { piece: 3, seed: 5 });
  eng.set({ mix: 1, energy: 1, evolve: 1 });
  eng.advance(40000).forEach(e => {
    assert(e.len >= 1 && e.note >= 0 && e.note <= 127 && e.vel >= 1 && e.vel <= 127, JSON.stringify(e));
  });
});
test("no overlapping same-note events inside one voice (no stuck Note Off order)", () => {
  data.pieces.forEach((p, i) => {
    const eng = new Engine(data, { piece: i, seed: 2 });
    eng.set({ mix: 1, energy: 0.6, evolve: 0 });
    const open = {};
    let abs = 0;
    for (let k = 0; k < p.ticks; k++) {
      eng.advance(1).forEach(e => {
        const key = e.voice + ":" + e.note, start = abs + e.tick;
        assert(!(open[key] > start), p.title + " overlap " + key + " at " + start);
        open[key] = start + e.len;
      });
      abs++;
    }
  });
});
test("hold loops the current section", () => {
  const eng = new Engine(data, { piece: 0, seed: 1 });
  eng.set({ hold: true });
  eng.advance(eng.sectionTicks * 3 + 5);
  assert(eng.pos < eng.sectionTicks, "pos " + eng.pos);
});
test("calibrator drifts baseline during long calm, not during touch", () => {
  const c = new Calibrator();
  for (let i = 0; i < 30; i++) c.feed(200);
  for (let i = 0; i < 1200; i++) c.feed(201.5);      // slow drift of +1.5
  assert(Math.abs(c.baseline - 201.5) < 0.3, "baseline " + c.baseline);
  const b = c.baseline;
  for (let i = 0; i < 250; i++) c.feed(320);         // 25 s held touch
  assert.strictEqual(c.baseline, b);
});

test("calibrator recovers when calibrated during a touch", () => {
  const c = new Calibrator();
  for (let i = 0; i < 30; i++) c.feed(300 + (i % 3));   // calibrated while touching
  let dev = 1;
  for (let i = 0; i < 400; i++) dev = c.feed(186 + (i % 3)); // 40 s calm afterwards
  assert(Math.abs(c.baseline - 187) < 3, "baseline " + c.baseline);
  assert(dev < 0.05, "dev " + dev);
});
test("measured range: steps 2..6 of the range session land on 0.1..1.0", () => {
  const c = new Calibrator();
  for (let i = 0; i < 30; i++) c.feed(175450 + (i % 2) * 10);
  const got = [170, 1880, 7900, 26920, 35820].map(d => { let v; for (let i = 0; i < 3; i++) v = c.feed(175450 - d); return v; });
  const want = [0.1, 0.325, 0.55, 0.775, 1.0];
  got.forEach((v, i) => assert(Math.abs(v - want[i]) < 0.03, "step " + (i + 2) + ": " + v.toFixed(3)));
  assert.strictEqual(c.feed(175450 - 114640), 1);         // electrode grip saturates
  let rest; for (let i = 0; i < 5; i++) rest = c.feed(175450); assert(rest === 0, "rest " + rest);
});
console.log(`\n${passed} passed, ${failed} failed`);
console.log("timeline (s: layer/mix/evolve/variation):");
for (let t = 0; t < 160; t += 10) {
  const l = at(t); console.log(`  ${String(t).padStart(3)}s  ${["Solo", "Duet", "Trio"][l.layer].padEnd(4)}  mix ${l.mix.toFixed(2)}  evolve ${l.evolve.toFixed(2)}  var ${l.variation}`);
}
process.exit(failed ? 1 : 0);
