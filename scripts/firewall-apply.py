"""Applies the Admin tab's firewall choices with ufw. Runs as root, from a root-owned copy.

Reads {data}/firewall.json, written by the service, and writes {data}/firewall-status.json.
Only the ports in the root-owned config can be opened, and only to home-network addresses.
Rules it manages carry a comment starting with "forge-"; other ufw rules are left alone.
"""
import ipaddress
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

CONFIG = sys.argv[1] if len(sys.argv) > 1 else "/etc/forge-firewall/config.json"
COMMENT = "forge-fw:"
LEGACY = "forge-assets"  # rules from make firewall-allow, on the service port
RULE_RE = re.compile(r"^ufw allow from (\S+) to any port (\d+) proto (tcp|udp)(?: comment '([^']*)')?$")


def ufw(*args: str) -> str:
    return subprocess.run(["ufw", *args], check=True, capture_output=True, text=True).stdout


def valid_source(s: str) -> str:
    net = ipaddress.ip_network(s, strict=False)
    if net.is_loopback or not net.is_private:
        raise ValueError(f"{s} is not a home-network address")
    if net.prefixlen < (16 if net.version == 4 else 48):
        raise ValueError(f"{s} is wider than a home network")
    return str(net) if net.num_addresses > 1 else str(net.network_address)


def desired(choice: dict, ports: dict) -> set[tuple[str, int, str, str]]:
    out = set()
    for rid, sources in (choice.get("rules") or {}).items():
        if rid not in ports:
            raise ValueError(f"unknown rule {rid}")
        for src in sources:
            for port, proto in ports[rid]:
                out.add((valid_source(src), int(port), proto, COMMENT + rid))
    return out


def current(ports: dict) -> set[tuple[str, int, str, str]]:
    service_ports = {p for p, _ in ports.get("forge", [])}
    out = set()
    for line in ufw("show", "added").splitlines():
        m = RULE_RE.match(line.strip())
        if not m:
            continue
        src, port, proto, comment = m.group(1), int(m.group(2)), m.group(3), m.group(4) or ""
        if comment.startswith(COMMENT) or (comment == LEGACY and port in service_ports):
            out.add((src, port, proto, comment))
    return out


def write_status(data_dir: str, status: dict) -> None:
    # Root writes into a folder the user owns: never follow a link, and hand the file to that user.
    final = os.path.join(data_dir, "firewall-status.json")
    tmp = final + ".tmp"
    try:
        os.unlink(tmp)
    except FileNotFoundError:
        pass
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    st = os.stat(data_dir)
    os.fchown(fd, st.st_uid, st.st_gid)
    with os.fdopen(fd, "w") as f:
        json.dump(status, f, indent=2)
        f.write("\n")
    os.rename(tmp, final)


def main() -> int:
    with open(CONFIG) as f:
        config = json.load(f)
    data_dir, ports = config["dataDir"], {k: [tuple(p) for p in v] for k, v in config["ports"].items()}
    status = {"at": datetime.now(timezone.utc).isoformat(), "ports": {k: [f"{p}/{t}" for p, t in v] for k, v in ports.items()}}
    try:
        path = os.path.join(data_dir, "firewall.json")
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW) if os.path.exists(path) else None
        choice = json.load(os.fdopen(fd)) if fd is not None else {}
        want = desired(choice, ports) if fd is not None else None
        if want is not None:
            # Delete first: an old rule with the same address and port would otherwise block the new one.
            have = current(ports)
            for src, port, proto, comment in sorted(have - want):
                ufw("delete", "allow", "from", src, "to", "any", "port", str(port), "proto", proto)
            for src, port, proto, comment in sorted(want - have):
                ufw("allow", "from", src, "to", "any", "port", str(port), "proto", proto, "comment", comment)
            active = ufw("status").startswith("Status: active")
            if choice.get("enabled") is True and not active:
                ufw("--force", "enable")
            elif choice.get("enabled") is False and active:
                ufw("disable")
        status.update(state="applied" if want is not None else "waiting", error=None)
    except (ValueError, KeyError, TypeError, json.JSONDecodeError, subprocess.CalledProcessError) as e:
        detail = e.stderr.strip() if isinstance(e, subprocess.CalledProcessError) else str(e)
        status.update(state="error", error=detail)
    status["active"] = ufw("status").startswith("Status: active")
    status["rules"] = sorted(f"{s} -> {p}/{t} ({c})" for s, p, t, c in current(ports))
    write_status(data_dir, status)
    return 0 if status["state"] != "error" else 1


if __name__ == "__main__":
    sys.exit(main())
