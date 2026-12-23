#!/usr/bin/env bash
# Adds FORGE_TOKEN and ADMIN_TOKEN (32 random bytes each), POSTGRES_PASSWORD and FORGE_HOST to .env if they are missing. Never prints secrets.
set -euo pipefail
cd "$(dirname "$0")/.."
touch .env
chmod 600 .env
# A last line without a newline would swallow the next key.
[[ -s .env && $(tail -c1 .env) != "" ]] && echo >> .env

if grep -qE '^FORGE_TOKEN=.{43,}' .env; then
  echo "FORGE_TOKEN is already set in .env; leaving it unchanged."
else
  sed -i '/^FORGE_TOKEN=/d' .env
  printf 'FORGE_TOKEN=%s\n' "$(python3 -I -c 'import secrets; print(secrets.token_urlsafe(32))')" >> .env
  echo "FORGE_TOKEN written to .env (not shown). Copy it from there to the game computer."
fi

if grep -qE '^ADMIN_TOKEN=.{43,}' .env; then
  echo "ADMIN_TOKEN is already set in .env; leaving it unchanged."
else
  sed -i '/^ADMIN_TOKEN=/d' .env
  printf 'ADMIN_TOKEN=%s\n' "$(python3 -I -c 'import secrets; print(secrets.token_urlsafe(32))')" >> .env
  echo "ADMIN_TOKEN written to .env (not shown). It opens the Admin tab, only on this computer."
fi

if grep -qE '^POSTGRES_PASSWORD=.{32,}' .env; then
  echo "POSTGRES_PASSWORD is already set in .env; leaving it unchanged."
else
  sed -i '/^POSTGRES_PASSWORD=/d' .env
  printf 'POSTGRES_PASSWORD=%s\n' "$(python3 -I -c 'import secrets; print(secrets.token_hex(24))')" >> .env
  echo "POSTGRES_PASSWORD written to .env (not shown). Only the service uses it."
fi

if grep -qE '^FORGE_HOST=.+' .env; then
  echo "FORGE_HOST is already set: $(grep -E '^FORGE_HOST=' .env | cut -d= -f2)"
else
  host=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1;i<NF;i++) if ($i=="src") print $(i+1)}')
  [[ -n $host ]] || { echo "Could not find this computer's home-network address; add FORGE_HOST=... to .env yourself." >&2; exit 1; }
  printf 'FORGE_HOST=%s\n' "$host" >> .env
  echo "FORGE_HOST=$host written to .env. Reserve this address for this computer in your router so it does not change."
fi
