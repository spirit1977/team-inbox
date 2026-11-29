#!/usr/bin/env bash
# Baut das Team-Paket für den Chrome Web Store:
#  - Web-App-URL fest in config.js eingebaut
#  - Versionsnummer automatisch hochgezählt (der Web Store verlangt bei jedem Update eine höhere Nummer)
#
# Aufruf: scripts/build-package.sh <web-app-url> <build-nummer> <ziel.zip>
set -euo pipefail

URL="${1:?Web-App-URL fehlt}"
BUILD="${2:?Build-Nummer fehlt}"
OUT="${3:?Zieldatei fehlt}"

if ! [[ "$URL" =~ ^https://script\.google\.com/.+/exec$ ]]; then
  echo "Die Web-App-URL muss mit https://script.google.com/ beginnen und auf /exec enden." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

cp -r "$ROOT/extension/." "$WORK/"

# Version: Haupt- und Nebennummer aus manifest.json, dritte Stelle = Build-Nummer
python3 - "$WORK/manifest.json" "$BUILD" <<'PY'
import json, sys
path, build = sys.argv[1], int(sys.argv[2])
m = json.load(open(path, encoding="utf-8"))
major, minor = (m["version"].split(".") + ["0", "0"])[:2]
m["version"] = f"{int(major)}.{int(minor)}.{build}"
json.dump(m, open(path, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
print("Version:", m["version"])
PY

python3 - "$WORK/config.js" "$URL" <<'PY'
import json, sys
open(sys.argv[1], "w", encoding="utf-8").write(
    "// Automatisch erstellt beim Bauen des Team-Pakets.\n"
    "self.TEAM_INBOX_CONFIG = {\n  webAppUrl: " + json.dumps(sys.argv[2]) + ",\n};\n")
PY

mkdir -p "$(dirname "$OUT")"
OUT_ABS="$(cd "$(dirname "$OUT")" && pwd)/$(basename "$OUT")"
rm -f "$OUT_ABS"
(cd "$WORK" && zip -qr "$OUT_ABS" . -x '.*')
echo "Team-Paket: $OUT_ABS"
