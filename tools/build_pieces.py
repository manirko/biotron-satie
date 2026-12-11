#!/usr/bin/env python3
"""Build data/pieces.json and web/pieces.js from the original MIDI editions.

Our own reduction (Biotron x Satie), written for this project:
  - grid: 12 ticks per quarter note (handles sixteenths and eighth triplets);
  - the real metre of each edition is kept (3/4 for the Gymnopedies);
  - lead  = highest right-hand note at each onset, with its real length;
  - bass  = lowest left-hand note at an onset when it lies at or below the
            piece's left-hand median pitch, with its real length;
  - inner = the other left-hand chord tones at that onset (up to three),
            plus up to two lower right-hand notes where the left hand is silent.
Every event is [start_tick, length_ticks, pitch] or, for inner, a chord
[start_tick, length_ticks, [pitches...]].

Sources: data/sources/*.mid (hashes checked against data/SOURCES.md).
Needs: pip install mido   (build-time only; the page and firmware do not.)
"""
import hashlib
import json
import statistics
import sys
from pathlib import Path

import mido

ROOT = Path(__file__).resolve().parent.parent
TPQ = 12  # ticks per quarter note in our grid

# file, title, collection, quarter-note tempo used by the engine, SHA-256
PIECES = [
    ("gymnopedie_1.mid", "Gymnopédie No. 1", "Gymnopédies", 66,
     "09ce7337b4bf42ba12e1aa64b4c7dc7fcfa6455f1070cb12f8880a755df97384"),
    ("gymnopedie_2.mid", "Gymnopédie No. 2", "Gymnopédies", 64,
     "02e8ae8d7e1f6073f12f62a61a63cf07b260a1cf49f4a9008ee4e3f8e1934d30"),
    ("gymnopedie_3.mid", "Gymnopédie No. 3", "Gymnopédies", 62,
     "fd1dceff4da08e997b083acc5b571bebe980bc89421b75b052dbb93ecf06ca23"),
    ("gnossienne_1.mid", "Gnossienne No. 1", "Gnossiennes", 66,
     "f49fc6c6653295e09350d64479d09b4c31091aa5dade81f2494383ab7e71708a"),
    ("gnossienne_2.mid", "Gnossienne No. 2", "Gnossiennes", 60,
     "31093d734a6c526cc285f8d9cd06cbf6f69d345355e3e7c29a42dc344511b092"),
    ("gnossienne_3.mid", "Gnossienne No. 3", "Gnossiennes", 54,
     "0f5f7eee5d30ae6b44aff73e5fdd3181223ddf36151f37369753c8ccbb53bedc"),
    ("ogive_1.mid", "Ogive No. 1", "Ogives", 64,
     "c5d04b51aa56c0cf62da44035aa08df8d0eaed4d52878435cbef1c737387d8bf"),
    ("ogive_2.mid", "Ogive No. 2", "Ogives", 96,
     "a933c5f998227996840261caa9e152e0834633feb4374deea22733b61259ebe0"),
    ("ogive_3.mid", "Ogive No. 3", "Ogives", 54,
     "3ba1ab719d3cbce80702726bf26ff2702059859d5646112eec7c6177352b881b"),
    ("ogive_4.mid", "Ogive No. 4", "Ogives", 92,
     "76605c9104fc7080af20cf648c2f91bc8d3737e1e9b00dbadd22d4bb91aa6ddc"),
]


def notes_of(track, tpb):
    """Absolute (on, off, pitch) in our grid for one MIDI track."""
    now, open_, out = 0, {}, []
    for msg in track:
        now += msg.time
        if msg.type == "note_on" and msg.velocity > 0:
            open_.setdefault(msg.note, []).append(now)
        elif msg.type in ("note_off", "note_on") and msg.note in open_ and open_[msg.note]:
            on = open_[msg.note].pop(0)
            a = round(on * TPQ / tpb)
            b = max(a + 1, round(now * TPQ / tpb))
            out.append((a, b, msg.note))
    return sorted(out)


def by_onset(notes):
    groups = {}
    for a, b, p in notes:
        groups.setdefault(a, []).append((b, p))
    return groups


def clip(events, total):
    """Cut each event so it ends no later than the next onset of that part."""
    events.sort(key=lambda e: e[0])
    for i, e in enumerate(events):
        nxt = events[i + 1][0] if i + 1 < len(events) else total
        e[1] = max(1, min(e[1], nxt - e[0]))
    return events


def reduce_piece(path, tpb_tracks):
    mid = mido.MidiFile(path)
    tpb = mid.ticks_per_beat
    num, den = 4, 4
    for msg in mid.tracks[0]:
        if msg.type == "time_signature":
            num, den = msg.numerator, msg.denominator
            break
    tracks = [t for t in mid.tracks if any(m.type == "note_on" for m in t)]
    rh, lh = notes_of(tracks[0], tpb), notes_of(tracks[1], tpb)
    total = max(b for _, b, _ in rh + lh)
    bar = int(num * 4 / den * TPQ)
    total = (total + bar - 1) // bar * bar

    lead = [[a, max(b for b, _ in g) - a, max(p for _, p in g)]
            for a, g in sorted(by_onset(rh).items())]
    lead = [[a, max(b - a for b, p in by_onset(rh)[a] if p == top), top]
            for a, _, top in lead]

    split = statistics.median(p for _, _, p in lh)
    bass, inner = [], []
    for a, g in sorted(by_onset(lh).items()):
        g.sort(key=lambda x: x[1])
        low_end, low = g[0]
        rest = g
        if low <= split:
            bass.append([a, low_end - a, low])
            rest = g[1:]
        if rest:
            pitches = sorted({p for _, p in rest})[-3:]
            inner.append([a, max(b for b, _ in rest) - a, pitches])
    # second right-hand voice fills the inner part where the left hand rests
    lh_on = {e[0] for e in inner}
    for a, g in sorted(by_onset(rh).items()):
        ps = sorted({p for _, p in g})
        if len(ps) >= 2 and a not in lh_on:
            inner.append([a, max(b for b, _ in g) - a, ps[:-1][-2:]])

    return {
        "bar": bar, "metre": [num, den], "ticks": total,
        "lead": clip(lead, total), "bass": clip(bass, total), "inner": clip(inner, total),
    }


def main():
    pieces = []
    for fname, title, coll, tempo, sha in PIECES:
        path = ROOT / "data" / "sources" / fname
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        if digest != sha:
            sys.exit(f"hash mismatch for {fname}: {digest}")
        p = reduce_piece(path, None)
        p.update({"title": title, "collection": coll, "tempo": tempo, "source": fname})
        pieces.append(p)
        print(f"{title:18} {p['metre'][0]}/{p['metre'][1]} bars={p['ticks']//p['bar']:3} "
              f"lead={len(p['lead']):4} bass={len(p['bass']):4} inner={len(p['inner']):4}")
    order = ["title", "collection", "source", "tempo", "metre", "bar", "ticks", "lead", "bass", "inner"]
    pieces = [{k: p[k] for k in order} for p in pieces]
    doc = {"format": "biotron-satie-pieces/2", "tpq": TPQ, "pieces": pieces}
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    (ROOT / "data" / "pieces.json").write_text(text + "\n", encoding="utf-8")
    (ROOT / "web" / "pieces.js").write_text(
        "/* Generated by tools/build_pieces.py. Score data: see data/SOURCES.md. */\n"
        "var SATIE_PIECES = " + text + ";\n", encoding="utf-8")
    print("bytes:", len(text))


if __name__ == "__main__":
    main()
