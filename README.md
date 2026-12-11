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

## What is in this repository

| Path | Contents |
| --- | --- |
| `web/index.html` | Self-contained web simulation, no build step. Open it locally. |
| `data/pieces.json` | Note data for ten Satie pieces: melody, bass and inner voice on a sixteenth-note grid. |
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

- Web simulation works as a public page (link above). Note: `web/index.html`
  is the earlier standalone build and does not yet include the Plantasia ×
  Rams redesign, the VHS/birds sound, or the Web MIDI module described
  above — sync it from the public page before treating this repository as
  the canonical source.
- Virtual test stand (headless Chromium, fake Web MIDI port): 59/59 checks —
  calibration about 1.5 s, test notes and solo/dense levels measured without
  clipping, hand proximity, stillness, mute/stop silence, MIDI in/out,
  SysEx only after confirmation, mobile layout without overflow.
- Not yet verified: a real Biotron over USB, timbre and birds by ear,
  iPhone Safari audio.
- Firmware port starts only after the simulation sounds convincing by ear.

## Licence

Code and documentation in this repository: MIT, see `LICENSE`.
Satie compositions: public domain. Gnossiennes score-edition data:
CC BY-SA 4.0, attributed in `LICENSE`. SATIE-1 and Biotron firmware remain
under their own licences and are referenced, not vendored here.
