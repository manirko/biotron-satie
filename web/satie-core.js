/* satie-core.js — Biotron × Satie music engine (pure logic, no DOM/WebAudio).
 *
 * Copyright (C) 2026 Andrey Manirko / Playtronica. GPL-3.0-only.
 * The section/Mix ideas follow SATIE-1 by OCKM Studio (GPL-3.0-only),
 * https://github.com/OCKM-STUDIO/SATIE-1 ; this file is written for Biotron.
 *
 * Three parts, all deterministic and integer-friendly so the same logic can
 * be ported to RP2040 C 1:1:
 *   Calibrator — raw plant frequency (10 Hz) → continuous deviation 0..1,
 *                with a slowly drifting baseline during calm periods.
 *   Mapper     — deviation, light and touch → Mix / Energy / Evolve with
 *                inertia: activity grows the arrangement, calm returns it to
 *                a clear solo line.
 *   Engine     — plays the full score of a piece (lead/bass/inner events with
 *                real lengths), layers Solo → Duet → Trio at bar lines, and
 *                changes its treatment every section (8 bars) when Evolve > 0.
 *
 * Engine output: events {tick, voice, note, vel (1..127), len (ticks)}.
 * The consumer turns ticks into time and MUST send Note Off after len —
 * every note has a length, and flush() lists nothing because nothing is
 * left open inside the engine.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SatieCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function hash32(x) {               // integer hash, same in C (uint32_t)
    x = (x ^ (x >>> 16)) >>> 0;
    x = Math.imul(x, 0x45d9f3b) >>> 0;
    x = (x ^ (x >>> 16)) >>> 0;
    x = Math.imul(x, 0x45d9f3b) >>> 0;
    return (x ^ (x >>> 16)) >>> 0;
  }

  /* ---------------- Calibrator ---------------- */
  function Calibrator(opts) {
    opts = opts || {};
    this.samplesNeeded = opts.samples || 30;   // 3 s at 10 Hz
    this.range = opts.range === undefined ? PLANT_RANGE : opts.range;
    this.reset();
  }
  Calibrator.prototype.reset = function () {
    this.buf = []; this.baseline = null; this.noise = 1; this.calm = 0; this.dev = 0;
    this.span = 40; this.rel = 0;
    this.win = []; this.stable = 0;
  };
  Calibrator.prototype.ready = function () { return this.baseline !== null; };
  /* feed one raw frequency sample; returns deviation 0..1 (continuous) */
  Calibrator.prototype.feed = function (f) {
    if (!(f > 0)) return this.dev;
    if (this.baseline === null) {
      this.buf.push(f);
      if (this.buf.length >= this.samplesNeeded) {
        var s = this.buf.slice().sort(function (a, b) { return a - b; });
        var med = s[s.length >> 1];
        var ad = s.map(function (v) { return Math.abs(v - med); }).sort(function (a, b) { return a - b; });
        this.baseline = med;
        // noise floor 0.02 % of baseline: the plant-stream firmware sends raw
        // counts (~170 000, steps of 10), so a dead-still plant has MAD ~0.
        // Lower quartile, not median: a 1 s twitch during calibration no
        // longer inflates the noise 25× (seen live 11.12: 840 instead of 34)
        this.noise = Math.max(1, ad[ad.length >> 2] * 2.5, med * 0.0002);
        this.buf = [];
      }
      return 0;
    }
    var d = Math.abs(f - this.baseline);
    var excess = Math.max(0, d - 2.5 * this.noise);
    // soft-saturating scale (same curve in C): a hand nearby is ~3..12× the
    // noise (0.27..0.6), a touch ~40× and more (> 0.83)
    var x = excess / this.noise;
    // Measured range (range session 11.12, plant-stream raw counts): knots of
    // |freq − baseline| / baseline for floor, 20 cm, 5 cm, one finger, palm,
    // pinch → 0, 0.1, 0.325, 0.55, 0.775, 1.0 (log-interpolated). Electrode
    // grip (~0.65) saturates at 1.0. Used only for raw counts (baseline >
    // 20 000); the Hz serial log keeps the adaptive curve below.
    if (this.range && this.baseline > 20000) {
      var dev0 = rangeDev(this.range, d / this.baseline, (2.5 * this.noise) / this.baseline);
      this.rel = d / this.baseline;
      this._drift(f, d);
      this.dev = dev0;
      return dev0;
    }
    // Adaptive range (log curve): `span` is the largest recent excess in
    // noise units (floor 40, decays back over ~60 s), so a touch hits 1.0 and
    // an approaching hand still spreads over 0.2..0.8 whatever the units
    // (serial log in Hz, or plant-stream raw counts where a touch is ~800×
    // noise). Old fixed curve x/(x+8) saturated at a hand's distance.
    if (x > this.span) this.span = x;
    else this.span = Math.max(40, this.span - (this.span - 40) * 0.0017);
    var dev = Math.min(1, Math.log(1 + x / 3) / Math.log(1 + this.span / 3));
    this.rel = d / this.baseline;
    this._drift(f, d);
    this.dev = dev;
    return dev;
  };
  Calibrator.prototype._drift = function (f, d) {
    // Baseline drift: only while the plant is calm for > 5 s, ~20 s time constant
    if (d < 2.5 * this.noise) {
      this.calm++;
      if (this.calm > 50) this.baseline += (f - this.baseline) * 0.005;
    } else this.calm = 0;
    // Re-baseline: the signal sat still far from baseline for 30 s (someone
    // touched the plant during calibration, or the contact moved). A moving
    // hand is never this still, so playing is not absorbed.
    this.win.push(f); if (this.win.length > 20) this.win.shift();
    if (this.win.length === 20) {
      var w = this.win.slice().sort(function (a, b) { return a - b; });
      var wm = w[10], spread = w[17] - w[2];
      if (spread < 4 * this.noise && Math.abs(wm - this.baseline) > 3 * this.noise) this.stable++;
      else this.stable = 0;
      if (this.stable > 300) { this.baseline = wm; this.stable = 0; }
    }
  };
  // Defaults from the range session 11.12 (~/ProjectData/biotron-satie/
  // range-session-2026-12-11.csv, baseline 175 450): medians of
  // |Δfreq| 170 / 1 880 / 7 900 / 26 920, ceiling = p95 of the pinch 36 190.
  var PLANT_RANGE = { rel: [0.00097, 0.0107, 0.0450, 0.1534, 0.2063],
                      dev: [0.1, 0.325, 0.55, 0.775, 1.0] };
  function rangeDev(r, rel, floorRel) {
    if (rel <= floorRel) return 0;
    var lx = Math.log(rel), k = r.rel, v = r.dev;
    if (rel >= k[k.length - 1]) return 1;
    if (rel <= k[0]) {   // floor → first knot, log-linear from 0
      var lf = Math.log(Math.max(floorRel, 1e-6));
      return v[0] * Math.max(0, (lx - lf) / (Math.log(k[0]) - lf));
    }
    for (var i = 1; i < k.length; i++) if (rel <= k[i]) {
      var a = Math.log(k[i - 1]), b = Math.log(k[i]);
      return v[i - 1] + (v[i] - v[i - 1]) * (lx - a) / (b - a);
    }
    return 1;
  }

  /* ---------------- Mapper ---------------- */
  function Mapper() { this.reset(); }
  Mapper.prototype.reset = function () {
    this.prevDev = 0; this.devS = 0; this.activity = 0; this.still = 0;
    this.mix = 0; this.energy = 0.2; this.evolve = 0;
  };
  /* dt in seconds; dev 0..1; light 0..1 (1 = bright); touch boolean */
  Mapper.prototype.update = function (dt, dev, light, touch) {
    // smooth first (0.3 s), then ignore flicker below 0.03 per step
    this.devS += (dev - this.devS) * (1 - Math.exp(-dt / 0.3));
    var dd = Math.abs(this.devS - this.prevDev);
    this.prevDev = this.devS;
    var motion = Math.max(0, dd - 0.03) / Math.max(dt, 0.02);   // per second
    dev = this.devS;
    var actT = clamp(dev * 0.9 + motion * 0.35 + (touch ? 0.4 : 0), 0, 1);
    var kA = 1 - Math.exp(-dt / (actT > this.activity ? 0.4 : 1.6));
    this.activity += (actT - this.activity) * kA;
    var calm = this.activity < 0.08 && !touch;
    this.still = calm ? Math.min(1, this.still + dt / 6) : Math.max(0, this.still - dt / 1.5);

    // Mix: a hand nearby reaches Duet in ~4 s and Trio in ~15 s; touching the
    // leaf opens the full Trio. Calm returns to Solo over ~10 s.
    var mixT = this.still > 0.5 ? 0 :
      clamp(0.1 + this.activity * 0.8, 0, touch ? 1 : 0.78) + (touch ? 0.3 : 0);
    mixT = clamp(mixT, 0, 1);
    var kM = 1 - Math.exp(-dt / (mixT > this.mix ? 8 : 10));
    this.mix += (mixT - this.mix) * kM;
    // Energy: quick, follows the hand and a little the light
    var enT = clamp(0.15 + this.activity * 0.75 + light * 0.15, 0, 1);
    this.energy += (enT - this.energy) * (1 - Math.exp(-dt / 1.2));
    // Evolve: slow memory of sustained activity; calm brings back the score
    if (this.activity > 0.25) this.evolve = Math.min(1, this.evolve + dt * this.activity / 40);
    if (this.still > 0.5) this.evolve = Math.max(0, this.evolve - dt / 25);
    return { mix: this.mix, energy: this.energy, evolve: this.evolve, activity: this.activity, still: this.still };
  };

  /* ---------------- Engine ---------------- */
  var LAYER_UP = [0.30, 0.62];     // Solo→Duet, Duet→Trio
  var LAYER_DOWN = [0.22, 0.52];   // hysteresis on the way back
  var VARIATION_NAMES = ["score", "air", "echo", "deep", "broken", "breath"];

  function Engine(data, opts) {
    opts = opts || {};
    this.data = data;
    this.tpq = data.tpq || 12;
    this.seed = (opts.seed >>> 0) || 1;
    this.ctl = { mix: 0, energy: 0.3, evolve: 0, hold: false };
    this.setPiece(opts.piece || 0);
  }
  Engine.VARIATION_NAMES = VARIATION_NAMES;
  Engine.prototype.setPiece = function (i) {
    var n = this.data.pieces.length;
    this.pieceIndex = ((i % n) + n) % n;
    var p = this.piece = this.data.pieces[this.pieceIndex];
    // A section is 8 bars; very long bars (Ogives) use the nearest whole
    // number of bars to 8 bars of 4/4.
    var bars = p.bar <= 3 * this.tpq * 2 ? 8 : Math.max(1, Math.round(32 * this.tpq / p.bar));
    this.sectionTicks = bars * p.bar;
    this.pos = 0; this.sectionNo = 0; this.sectionStart = 0;
    this.variation = 0; this.amount = 0;
    this.layer = 0; this.gain = [1, 0, 0];
    this.idx = { lead: 0, bass: 0, inner: 0 };
  };
  Engine.prototype.set = function (c) {
    for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k)) this.ctl[k] = c[k];
  };
  Engine.prototype.state = function () {
    var p = this.piece;
    return {
      piece: this.pieceIndex, title: p.title, pos: this.pos, ticks: p.ticks,
      bar: Math.floor(this.pos / p.bar), barsTotal: Math.round(p.ticks / p.bar),
      sectionNo: this.sectionNo, barInSection: Math.floor((this.pos - this.sectionStart) / p.bar),
      sectionBars: Math.round(this.sectionTicks / p.bar),
      layer: this.layer, layerName: ["Solo", "Duet", "Trio"][this.layer],
      variation: this.variation, variationName: VARIATION_NAMES[this.variation],
      amount: this.amount, gain: this.gain.slice()
    };
  };
  Engine.prototype._seek = function (pos) {
    var p = this.piece;
    function first(list) { var i = 0; while (i < list.length && list[i][0] < pos) i++; return i; }
    this.idx = { lead: first(p.lead), bass: first(p.bass), inner: first(p.inner) };
    this.pos = pos;
  };
  Engine.prototype._onBar = function () {
    var m = this.ctl.mix, L = this.layer;
    if (L < 2 && m >= LAYER_UP[L]) L++;
    else if (L > 0 && m < LAYER_DOWN[L - 1]) L--;
    this.layer = L;
  };
  Engine.prototype._onSection = function () {
    this.sectionNo++;
    var ev = this.ctl.evolve;
    this.variation = ev < 0.08 ? 0 : 1 + hash32(this.seed * 131 + this.sectionNo) % 5;
  };
  /* advance by `ticks` (integer); returns events with tick offsets from now */
  Engine.prototype.advance = function (ticks) {
    var out = [], p = this.piece, tpq = this.tpq;
    for (var k = 0; k < ticks; k++) {
      var pos = this.pos;
      if (pos % p.bar === 0) this._onBar();
      // section boundary (also wraps the piece)
      if (pos !== this.sectionStart && (pos - this.sectionStart) % this.sectionTicks === 0) {
        if (this.ctl.hold) { this._seek(this.sectionStart); pos = this.pos; }
        else { this.sectionStart = pos; this._onSection(); }
      }
      // gains glide toward the layer over one bar; amount ramps in over a bar
      var step = 1 / p.bar;
      for (var v = 0; v < 3; v++) {
        var tg = v <= this.layer ? 1 : 0;
        this.gain[v] = tg > this.gain[v] ? Math.min(tg, this.gain[v] + step) : Math.max(tg, this.gain[v] - step);
      }
      var amtT = this.variation ? this.ctl.evolve : 0;
      this.amount += (amtT - this.amount) * Math.min(1, 4 * step);
      this._emit(pos, k, out, tpq);
      this.pos = pos + 1;
      if (this.pos >= p.ticks) {           // piece ends: start again, new section
        this._seek(0); this.sectionStart = 0; this._onSection();
      }
    }
    return out;
  };
  Engine.prototype._vel = function (voice, pos, accent) {
    var e = this.ctl.energy, p = this.piece;
    var base = voice === "lead" ? 70 : voice === "bass" ? 62 : 44;
    var down = pos % p.bar === 0 ? 1 : 0;
    var v = base * (0.6 + 0.55 * e) + down * 8 * e + (accent || 0);
    return clamp(Math.round(v), 1, 127);
  };
  Engine.prototype._take = function (name, pos) {
    var list = this.piece[name], i = this.idx[name], hit = [];
    while (i < list.length && list[i][0] === pos) { hit.push(list[i]); i++; }
    while (i < list.length && list[i][0] < pos) i++;
    this.idx[name] = i;
    return hit;
  };
  Engine.prototype._chance = function (pos, salt) {
    return (hash32(pos * 2654435761 + this.seed * 97 + this.sectionNo * 7919 + salt) % 1000) / 1000 < this.amount;
  };
  Engine.prototype._emit = function (pos, k, out, tpq) {
    var self = this, varn = this.variation;
    // LEAD — always present: the score line stays recognisable
    this._take("lead", pos).forEach(function (e) {
      var note = e[2], len = e[1], ch = self._chance(pos, 1);
      if (ch && varn === 5 && len <= tpq / 4 && pos % tpq !== 0) return;   // breath: drop a passing sixteenth
      if (ch && varn === 1 && note < 76) note += 12;                       // air: lift an octave
      var vel = Math.round(self._vel("lead", pos) * (0.35 + 0.65 * self.gain[0]));
      out.push({ tick: k, voice: "lead", note: note, vel: vel, len: len });
      if (ch && varn === 2 && len >= tpq / 2)                               // echo above, quietly
        out.push({ tick: k + (len >> 1), voice: "lead", note: Math.min(108, note + 12), vel: Math.max(1, vel * 0.4 | 0), len: len >> 1 });
    });
    // BASS — Duet and up
    var bassHits = this._take("bass", pos);
    if (this.gain[1] > 0.02) bassHits.forEach(function (e) {
      var note = e[2];
      if (self._chance(pos, 2) && varn === 3 && note >= 40) note -= 12;    // deep
      var vel = Math.max(1, Math.round(self._vel("bass", pos) * self.gain[1]));
      out.push({ tick: k, voice: "bass", note: note, vel: vel, len: e[1] });
    });
    // INNER — Trio
    var innerHits = this._take("inner", pos);
    if (this.gain[2] > 0.02) innerHits.forEach(function (e) {
      var notes = e[2], len = e[1];
      var broken = self._chance(pos, 3) && varn === 4 && notes.length > 1;
      notes.forEach(function (n, j) {
        var off = broken ? j * Math.max(1, tpq / 4 | 0) : 0;
        if (off >= len) return;
        var vel = Math.max(1, Math.round(self._vel("inner", pos) * self.gain[2]));
        out.push({ tick: k + off, voice: "inner", note: n, vel: vel, len: len - off });
      });
    });
  };
  /* milliseconds per tick at a tempo multiplier */
  Engine.prototype.msPerTick = function (tempoMul) {
    return 60000 / (this.piece.tempo * (tempoMul || 1)) / this.tpq;
  };

  return { PLANT_RANGE: PLANT_RANGE, Calibrator: Calibrator, Mapper: Mapper, Engine: Engine, hash32: hash32,
           LAYER_UP: LAYER_UP, LAYER_DOWN: LAYER_DOWN };
});
