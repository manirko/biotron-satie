#!/bin/sh
# Biotron × Satie — локальный запуск: мост сырого сигнала + страница.
# ./run.sh          — с реальным Biotron по USB
# ./run.sh --demo   — без устройства, синтетическое растение
cd "$(dirname "$0")"
# Свой venv: Homebrew-Python запрещает pip --user (PEP 668).
PY=python3
if [ ! -x .venv/bin/python ]; then python3 -m venv .venv 2>/dev/null || true; fi
if [ -x .venv/bin/python ]; then
  PY=.venv/bin/python
  $PY -c "import mido, rtmidi" 2>/dev/null || {
    echo "Ставлю mido и python-rtmidi в .venv (нужны, чтобы включить сырой режим Biotron)…"
    $PY -m pip install --quiet mido python-rtmidi || echo "Не вышло — сырой режим включится через Web MIDI в браузере."
  }
fi
URL=http://127.0.0.1:8765/
( sleep 1; open -a "Brave Browser" "$URL" 2>/dev/null || open "$URL" 2>/dev/null || xdg-open "$URL" ) &
exec $PY tools/biotron_bridge.py "$@"
