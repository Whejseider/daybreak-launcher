#!/usr/bin/env bash
# Genera (una sola vez) el par de claves del updater de Tauri, guarda la privada
# en GitHub Secrets y escribe la publica en src-tauri/tauri.conf.json.
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="${REPO:-Whejseider/daybreak-launcher}"
KEYDIR="${HOME}/.config/daybreak-launcher"
KEYFILE="${KEYDIR}/daybreak-launcher.key"
PASSFILE="${KEYDIR}/key-password.txt"

mkdir -p "$KEYDIR"
chmod 700 "$KEYDIR"

if [[ ! -f "$KEYFILE" ]]; then
  PASS="$(openssl rand -hex 24)"
  printf '%s' "$PASS" > "$PASSFILE"
  chmod 600 "$PASSFILE"
  npx tauri signer generate --ci -p "$PASS" -w "$KEYFILE" >/dev/null
  echo "Clave nueva generada en $KEYFILE"
else
  if [[ ! -f "$PASSFILE" ]]; then
    echo "ERROR: existe $KEYFILE pero falta $PASSFILE (la contraseña de esa clave)." >&2
    exit 1
  fi
  PASS="$(cat "$PASSFILE")"
  echo "Reutilizando clave existente en $KEYFILE"
fi

if [[ ! -f "${KEYFILE}.pub" ]]; then
  echo "ERROR: falta la clave pública ${KEYFILE}.pub" >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: gh no está autenticado. Ejecutá 'gh auth login' y volvé a intentar." >&2
  exit 1
fi

gh secret set TAURI_SIGNING_PRIVATE_KEY --repo "$REPO" < "$KEYFILE"
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --repo "$REPO" --body "$PASS"
echo "Secretos cargados en GitHub: TAURI_SIGNING_PRIVATE_KEY y TAURI_SIGNING_PRIVATE_KEY_PASSWORD"

PUB="$(cat "${KEYFILE}.pub")"
python3 - "$PUB" <<'PY'
import json, sys
path = 'src-tauri/tauri.conf.json'
with open(path, encoding='utf-8') as f:
    cfg = json.load(f)
cfg.setdefault('plugins', {}).setdefault('updater', {})['pubkey'] = sys.argv[1].strip()
with open(path, 'w', encoding='utf-8') as f:
    json.dump(cfg, f, indent=2, ensure_ascii=False)
    f.write('\n')
PY

echo "Pubkey actualizada en src-tauri/tauri.conf.json"
echo "IMPORTANTE: guardá una copia de $KEYDIR (clave privada + contraseña) en un lugar seguro y fuera del repo."
