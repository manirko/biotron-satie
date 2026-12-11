#!/bin/sh
# Biotron × Satie — локальный запуск: мост сырого сигнала + страница.
# ./run.sh          — с реальным Biotron по USB
# ./run.sh --demo   — без устройства, синтетическое растение
cd "$(dirname "$0")"
python3 -c "import mido, rtmidi" 2>/dev/null || {
  echo "Ставлю mido и python-rtmidi (нужны, чтобы включить сырой режим Biotron)…"
  python3 -m pip install --user --quiet mido python-rtmidi || echo "Не вышло — сырой режим включится через Web MIDI в браузере."
}
URL=http://127.0.0.1:8765/
( sleep 1; open -a "Brave Browser" "$URL" 2>/dev/null || open "$URL" 2>/dev/null || xdg-open "$URL" ) &
exec python3 tools/biotron_bridge.py "$@"
