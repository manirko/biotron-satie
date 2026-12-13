# Biotron × Satie

Warm earth music for plants… and the people who love them.

An open-source project to bring the musical logic of Erik Satie into
[Playtronica Biotron](https://playtronica.com): the plant and the light
control how a Satie score develops. The score plays through recognisably,
while the treatment evolves in eight-bar sections and the arrangement grows
from Solo to Duet to Trio as the plant becomes active, then returns to
transparent solo when it rests.

**Live simulation:** https://muse.ai/s/biotron-x-satie-us6x0xhmmxqtxgc/FXmt5_SA4pfyet_zXeXO7V_EEVRxoq18JDWUUQjpF_g

Move the mouse or a finger near the plant. Closer and livelier movement
raises Mix and Energy: the Gymnopédie grows a bass and a third voice.
Move away and it becomes solo again. Click the plant to hold a section.

## Run it with a real Biotron (Mac)

```sh
git clone https://github.com/manirko/biotron-satie && cd biotron-satie
./run.sh            # Biotron on USB; opens http://127.0.0.1:8765/ in Brave
./run.sh --demo     # no device: a synthetic plant
```

Press **Старт**, then **Сырой сигнал Biotron**. The page now reads the
plant's raw generator frequency, the light sensor and the three buttons
ten times a second over USB serial — continuous, not stepped MIDI notes.
For the first 3 seconds do not touch the plant (calibration). The switch
lives in the Biotron's RAM only (no flash write); **Вернуть Biotron в
обычный режим** or unplugging restores normal behaviour. Buttons on the
device: finger = next piece, bottom = next mood, top = mute.

## What is in this repository

| Path | Contents |
| --- | --- |
| `web/index.html` | Web simulation, no build step (with `pieces.js` and `satie-core.js`). |
| `web/satie-core.js` | Pure music engine (no DOM/WebAudio), port-ready for RP2040: calibrator with baseline drift, mapper, score engine. |
| `web/pieces.js`, `data/pieces.json` | Our own reduction of ten Satie scores: lead, bass, inner with real lengths and metre. |
| `data/sources/`, `data/SOURCES.md` | Original MIDI editions, hashes and licences. |
| `tools/build_pieces.py` | Rebuilds the score data from `data/sources/`. |
| `tools/biotron_bridge.py`, `run.sh` | Local bridge: Biotron USB serial → page (stdlib Python), serves `web/`. |
| `tests/engine.test.js` | Host tests: Solo → Duet → Trio and back, full score, no stuck notes (`node tests/engine.test.js`). |
| `docs/HANDOFF.md` | Project state, decisions already taken, and the order of work. Start here. |
| `docs/claude-brief.md` | The original brief: goal, MIDI compromises, plant mapping, acceptance criteria. |
| `docs/biotron-research.md` | Deep research into the Biotron firmware from its source code. |
| `docs/design-direction.md` | Visual direction: Plantasia (1976) × Dieter Rams. |
| `docs/sound-design.md` | Sound design: modular-synth taste instead of chiptune, VHS/tape background, birds. |
| `docs/midi-communication.md` | The Playtronica MIDI communication module: TouchMe, Biotron, settings and synth sites. |

## The open-source stack

Everything here is built from open parts, and the whole stack is described
so anyone can reproduce, port or fork it.

- **Music logic** — studied from [SATIE-1](https://github.com/OCKM-STUDIO/SATIE-1),
  community firmware for the M-VAVE FM-1: ten complete Satie score reductions
  (Gymnopédies 1–3, Gnossiennes 1–3, Ogives 1–4), five moods, Evolve
  sections of 128 sixteenth steps (eight bars) with deterministic variation,
  Mix leading Solo → Duet → Trio. The logic is reimplemented here, not copied:
  SATIE-1 code is GPL-3.0, and this project keeps a clean path for a
  commercial device by writing its own engine from the studied logic.
- **Scores** — Erik Satie's compositions are public domain. Gymnopédies and
  Ogives editions used for the reductions are public domain; Gnossiennes
  edition data is CC BY-SA 4.0 and is attributed as such (see `LICENSE`).
  For a shipped product, make fresh reductions from public-domain sources or
  keep the attribution and share-alike.
- **Plant input** — modelled on the
  [Biotron firmware](https://github.com/Playtronica/biotron-firmware)
  (RP2040 / Pico SDK, TinyUSB): an analogue front end turns the impedance
  between two plant contacts into a pulse frequency, counted every 100 ms;
  calibration measures the baseline frequency and its typical noise;
  deviation from baseline is quantised through Fibonacci-like thresholds
  scaled by that noise into a plant counter, sent as CC90. Three capacitive
  buttons, plant on MIDI channel 2, light on channel 3.
- **MIDI** — class-compliant USB MIDI, no drivers. Web MIDI in Chrome/Edge
  connects a real Biotron or TouchMe to the page: notes and CC90 drive the
  same activity/touch/stillness features as the mouse. Satie parts go back
  out over MIDI (lead/bass/inner on channels 2/3/4 by default, optional
  drums on 10, one-channel compromise for simple synths). Device settings
  use Playtronica SysEx `F0 14 0D <command> <data…> F7` and are only ever
  sent on an explicit button press, because the device writes settings to
  flash on every command.
- **Sound** — WebAudio modular voices, no samples: detuned oscillators with
  pitch drift, delayed vibrato, portamento lead in the spirit of Mort
  Garson's *Mother Earth's Plantasia* (1976, Moog modular), 24 dB/oct
  lowpass cascade with cutoff envelope, soft attacks and long releases,
  ensemble chorus, tempo delay, reverb. No overload: headroom and a soft
  limiter on the master. Background taste is VHS/tape — wow and flutter,
  tape hiss, leaf rustle breathing with plant activity and light, and a
  few distant birds, all far under the music and switchable off.
- **Design** — the Plantasia record sleeve as a system (warm paper, deep
  plant green, terracotta pot, golden sound arcs, catalogue typography in
  the corners) filtered through Dieter Rams' ten principles: understandable
  without instructions, as little design as possible, honest, unobtrusive,
  thorough down to the last detail. The sleeve artwork itself is not copied.
- **Firmware target** — RP2040. The engine is kept as a pure module with no
  DOM or WebAudio so it can port one-to-one once the simulation sounds
  convincing. Biotron has no built-in synthesis: timbre and effects are
  translated into MIDI (velocity from activity, CC74 brightness from light,
  CC91/93 space, Program Change per mood, recommended synth presets).

## Status

- The page plays the full score through `satie-core.js` (earlier builds
  looped four chords with a random lead; that is gone). Evolve changes the
  treatment only at section lines; Evolve 0 plays every lead note untouched.
- Host tests: 10/10 (`node tests/engine.test.js`). Headless browser run with
  `./run.sh --demo`: calm → Solo, hand → Duet in ~5 s → Trio, hand away →
  Duet → Solo and the clean score, no page errors.
- Not yet verified: a real Biotron in raw mode (button thresholds are
  adaptive guesses until measured), timbre by ear, iPhone Safari audio.
- Firmware: planned as a mod in the Biotron firmware mod system
  (`MODS/<name>/`), same engine logic in C.

## Licence

GPL-3.0-only, the same licence as SATIE-1 and the Biotron firmware — see
`LICENSE` and `NOTICE.md`. Satie's compositions are public domain; score
editions and their licences (public domain, CC BY-SA 4.0 for the
Gnossiennes) are listed in `data/SOURCES.md`.
