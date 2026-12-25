#!/usr/bin/env bash
# Installs the root helper that applies the Admin tab's firewall choices. Run with sudo, from the project root.
# The helper is copied to a root-owned place, so programs running as you can't change what root runs.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Run it as: make firewall-install"; exit 1; }
command -v ufw >/dev/null || { echo "ufw is not installed."; exit 1; }

root=$(pwd)
data="$root/data/forge"
[ -d "$data" ] || { echo "No $data. Run make dirs first."; exit 1; }
port=$(grep -E '^FORGE_PORT=' .env 2>/dev/null | cut -d= -f2 || true)
port=${port:-8765}
case "$port" in ''|*[!0-9]*) echo "FORGE_PORT in .env must be a number."; exit 1;; esac

install -d -o root -g root -m 0755 /usr/local/lib/forge-firewall /etc/forge-firewall
install -o root -g root -m 0755 scripts/firewall-apply.py /usr/local/lib/forge-firewall/apply.py

# The only ports the Admin tab can open. Changing this list needs this script again.
cat > /etc/forge-firewall/config.json <<EOF
{
  "dataDir": "$data",
  "ports": {
    "forge": [[$port, "tcp"]],
    "cam": [[8554, "tcp"], [8888, "tcp"]],
    "ssh": [[22, "tcp"]],
    "vision": [[8766, "tcp"]]
  }
}
EOF
chmod 0644 /etc/forge-firewall/config.json

cat > /etc/systemd/system/forge-firewall.service <<EOF
[Unit]
Description=Apply the Forge Assets Admin tab's firewall choices

[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/lib/forge-firewall/apply.py
NoNewPrivileges=yes
PrivateTmp=yes
EOF

cat > /etc/systemd/system/forge-firewall.path <<EOF
[Unit]
Description=Watch the Forge Assets Admin tab's firewall choices

[Path]
PathChanged=$data/firewall.json

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now forge-firewall.path
systemctl start forge-firewall.service || true
echo "Installed. The Admin tab's Firewall section now changes ufw."
cat "$data/firewall-status.json" 2>/dev/null || echo "No status yet. Check it with make firewall-log."
