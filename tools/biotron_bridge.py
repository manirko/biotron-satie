#!/usr/bin/env python3
"""Biotron raw-signal bridge for the Biotron × Satie page (macOS/Linux).

Reads the Biotron's USB serial (CDC) log — raw plant generator frequency,
light sensor ADC and the three touch buttons, 10 times a second — and
streams it to the page as Server-Sent Events. It also serves web/ so the
page runs at http://127.0.0.1:8765/ in Brave without any build step.

Only the Python standard library is needed. If `mido` + `python-rtmidi`
are installed, the bridge can switch the Biotron into raw mode itself;
otherwise the page does it through Web MIDI. Nothing is sent to the device
until you press "Сырой сигнал" on the page (or pass --enable).

What is sent (RAM only, no flash write, undone by unplugging):
  F0 0B 14 0D 03 F7  logger on   (JSON lines on USB serial)
  F0 0B 14 0D 00 F7  test mode   (raw frequency, light ADC, buttons)
and on exit:
  F0 0B 14 0D 02 F7  play mode   (normal Biotron again)
  F0 0B 14 0D 04 F7  logger off

Usage:
  python3 tools/biotron_bridge.py            # open http://127.0.0.1:8765/
  python3 tools/biotron_bridge.py --demo     # no device: synthetic plant
  python3 tools/biotron_bridge.py --port /dev/cu.usbmodem1101
"""
import argparse
import glob
import http.server
import json
import math
import os
import queue
import random
import select
import socketserver
import sys
import threading
import time

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
SYSEX = {
    "logger_on": [0xF0, 0x0B, 0x14, 0x0D, 0x03, 0xF7],
    "test_on": [0xF0, 0x0B, 0x14, 0x0D, 0x00, 0xF7],
    "play": [0xF0, 0x0B, 0x14, 0x0D, 0x02, 0xF7],
    "logger_off": [0xF0, 0x0B, 0x14, 0x0D, 0x04, 0xF7],
}

clients = []
clients_lock = threading.Lock()
status = {"device": None, "mode": "waiting", "frames": 0, "midi": None, "midi_in": None, "stream": False}


def broadcast(obj):
    data = ("data: " + json.dumps(obj) + "\n\n").encode()
    with clients_lock:
        for q in list(clients):
            try:
                q.put_nowait(data)
            except queue.Full:
                pass


# ---------------- MIDI (optional) ----------------
def midi_send(names):
    try:
        import mido  # noqa
    except ImportError:
        status["midi"] = "no-mido"
        return False
    outs = [n for n in mido.get_output_names() if "biotron" in n.lower()]
    if not outs:
        status["midi"] = "no-port"
        return False
    with mido.open_output(outs[0]) as port:
        for n in names:
            port.send(mido.Message("sysex", data=SYSEX[n][1:-1]))
            time.sleep(0.05)
    status["midi"] = outs[0]
    return True


def decode_stream(data):
    """plant-stream mod frame (sysex data without F0/F7) -> raw frame, or None.

    F0 7D 42 53 01 <seq> <status> <freq x3> <base x3> <noise x2> <light x2> <pads> F7
    Mirrors mod_plant_stream_unpack() in biotron-firmware-mods MODS/plant-stream.
    """
    d = list(data)
    if len(d) != 17 or d[:4] != [0x7D, 0x42, 0x53, 0x01] or any(b & 0x80 for b in d):
        return None

    def g(i, n):
        v = 0
        for b in d[i:i + n]:
            v = (v << 7) | b
        return v

    pads = d[16]
    return {"src": "raw", "via": "stream", "seq": d[4], "state": d[5],
            "freq": g(6, 3), "base": g(9, 3), "noise": g(12, 2), "light": g(14, 2),
            "buttons": [pads & 1, (pads >> 1) & 1, (pads >> 2) & 1], "muted": (pads >> 3) & 1}


def midi_relay_loop():
    """Forward Biotron's own MIDI to the page.

    Port 1: notes and CC 90 (fallback when the serial log is silent).
    Port 2: plant-stream mod frames (10 Hz raw sensor values), if that firmware is flashed.
    Read-only: nothing is sent to the device here.
    """
    try:
        import mido
    except ImportError:
        return
    while True:
        names = [n for n in mido.get_input_names() if "biotron" in n.lower()]
        if not names:
            time.sleep(2)
            continue
        ports = []
        try:
            ports = [mido.open_input(n) for n in names]
            status["midi_in"] = ", ".join(names)
            last_seen = time.time()
            while True:
                got = False
                for port in ports:
                    for msg in port.iter_pending():
                        got = True
                        if msg.type in ("note_on", "note_off", "control_change"):
                            broadcast({"src": "midi", "t": time.time(), "bytes": msg.bytes()})
                        elif msg.type == "sysex":
                            frame = decode_stream(msg.data)
                            if frame:
                                frame["t"] = time.time()
                                status["frames"] += 1
                                status["stream"] = True
                                broadcast(frame)
                if got:
                    last_seen = time.time()
                    continue
                time.sleep(0.005)
                if time.time() - last_seen > 5 and not set(names) <= set(mido.get_input_names()):
                    break
        except (OSError, IOError):
            pass
        finally:
            for port in ports:
                try:
                    port.close()
                except Exception:
                    pass
        status["midi_in"] = None
        status["stream"] = False
        time.sleep(1)


def open_serial(path):
    import termios
    fd = os.open(path, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    attrs = termios.tcgetattr(fd)
    attrs[0] = 0                                   # iflag raw
    attrs[1] = 0                                   # oflag raw
    attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    attrs[3] = 0                                   # lflag raw
    attrs[4] = attrs[5] = termios.B115200
    termios.tcsetattr(fd, termios.TCSANOW, attrs)
    return fd


def candidates(explicit):
    if explicit:
        return [explicit]
    return sorted(glob.glob("/dev/cu.usbmodem*") + glob.glob("/dev/ttyACM*"))


def parse(line):
    try:
        j = json.loads(line)
    except ValueError:
        return None
    if "generator_freq" in j:                       # test mode: raw
        b = j.get("buttons_state", {})
        return {"src": "raw", "freq": j["generator_freq"], "light": j.get("photoresistor_adc"),
                "buttons": [b.get("finger_button", 0), b.get("button_bottom", 0), b.get("button_top", 0)]}
    if "Freq" in j:                                  # normal play log
        return {"src": "log", "freq": j["Freq"], "avg": j.get("AverageFreq"),
                "plantNote": j.get("PlantNote"), "lightNote": j.get("LightNote")}
    return None


def serial_loop(explicit):
    while True:
        for path in candidates(explicit):
            try:
                fd = open_serial(path)
            except OSError:
                continue
            status["device"], status["mode"] = path, "connected"
            buf = b""
            last = time.time()
            try:
                while True:
                    r, _, _ = select.select([fd], [], [], 1.0)
                    if r:
                        chunk = os.read(fd, 4096)
                        if not chunk:
                            raise OSError("closed")
                        buf += chunk
                        while b"\n" in buf:
                            line, buf = buf.split(b"\n", 1)
                            frame = parse(line.decode("utf-8", "replace").strip())
                            if frame:
                                frame["t"] = time.time()
                                status["frames"] += 1
                                status["mode"] = frame["src"]
                                last = time.time()
                                broadcast(frame)
                    elif time.time() - last > 3:
                        status["mode"] = "connected-silent"
                        broadcast({"src": "status", **status})
                        last = time.time()
            except OSError:
                pass
            finally:
                os.close(fd)
                status["device"], status["mode"] = None, "waiting"
        time.sleep(1)


def demo_loop():
    status["device"], status["mode"] = "demo", "raw"
    t0, wander = time.time(), 0.0
    while True:
        t = time.time() - t0
        wander = max(-3, min(3, wander + random.uniform(-0.3, 0.3)))
        c = t % 90                                   # 30 s calm, 30 s hand, 30 s calm
        hand = (0.55 + 0.45 * math.sin(t / 2.3)) if 30 < c < 60 else 0.0
        touch = 42 < c < 46
        f = 186 + wander + hand * 45 + (110 if touch else 0) + random.uniform(-1, 1)
        broadcast({"src": "raw", "t": time.time(), "freq": round(f),
                   "light": int(2000 + 1500 * math.sin(t / 23.0)),
                   "buttons": [0, 0, 0]})
        status["frames"] += 1
        time.sleep(0.1)


# ---------------- HTTP ----------------
class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=WEB, **kw)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path.startswith("/events"):
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            q = queue.Queue(maxsize=200)
            with clients_lock:
                clients.append(q)
            try:
                self.wfile.write(("data: " + json.dumps({"src": "status", **status}) + "\n\n").encode())
                while True:
                    try:
                        self.wfile.write(q.get(timeout=5))
                    except queue.Empty:
                        self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                with clients_lock:
                    clients.remove(q)
            return
        if self.path.startswith("/status"):
            return self._json(status)
        return super().do_GET()

    def do_POST(self):
        # explicit user action from the page: switch raw mode on/off
        if self.path.startswith("/raw/on"):
            ok = midi_send(["logger_on", "test_on"])
            return self._json({"ok": ok, **status})
        if self.path.startswith("/raw/off"):
            ok = midi_send(["play", "logger_off"])
            return self._json({"ok": ok, **status})
        self.send_error(404)

    def _json(self, obj):
        body = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", help="serial device, e.g. /dev/cu.usbmodem1101")
    ap.add_argument("--http", type=int, default=8765)
    ap.add_argument("--demo", action="store_true", help="synthetic plant, no device")
    ap.add_argument("--enable", action="store_true", help="send raw-mode SysEx at start (needs mido)")
    args = ap.parse_args()

    threading.Thread(target=demo_loop if args.demo else serial_loop,
                     args=() if args.demo else (args.port,), daemon=True).start()
    if not args.demo:
        threading.Thread(target=midi_relay_loop, daemon=True).start()
    if args.enable and not args.demo:
        print("raw mode:", midi_send(["logger_on", "test_on"]), status["midi"])
    srv = Server(("127.0.0.1", args.http), Handler)
    print(f"Biotron × Satie: open http://127.0.0.1:{args.http}/  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if args.enable and not args.demo:
            midi_send(["play", "logger_off"])


if __name__ == "__main__":
    main()
