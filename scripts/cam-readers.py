"""Turn addresses into the fake camera's viewer list: home-network IPs only, plus this computer."""
import ipaddress
import sys

nets = {"127.0.0.1/32"}
for item in " ".join(sys.argv[1:]).replace(",", " ").split():
    try:
        net = ipaddress.ip_network(item, strict=False)
    except ValueError:
        print(f"Skipped {item}: not an IP address", file=sys.stderr)
        continue
    if not net.is_private:
        print(f"Skipped {item}: not a home-network address", file=sys.stderr)
        continue
    nets.add(str(net))
print(",".join(sorted(nets)))
