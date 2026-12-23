# Connecting the game computer

Forge Assets runs on the asset computer (`192.168.0.217`). The game computer (`192.168.0.247`, set in `MCP_RECEIVERS` in [.env](../.env)) reaches it over the home network.

## 1. Open the port for the game computer only (asset computer, you)

```bash
make firewall-help        # prints the exact command, one per address in MCP_RECEIVERS
```

It prints:

```bash
sudo ufw allow from 192.168.0.247 to any port 8765 proto tcp comment 'forge-assets'
```

Run that yourself. Nothing else needs opening, and ComfyUI (port 8188) must never be opened: it listens on `127.0.0.1` only.

The service also refuses any address that isn't in `MCP_RECEIVERS`, even if the firewall lets it through. To add a computer later:
1. Add its address to `MCP_RECEIVERS`, separated by a comma.
2. Run `make forge-restart`.
3. Run the new line from `make firewall-help`.

Reserve `192.168.0.217` for the asset computer in your router, so it doesn't change. If it does change, update `FORGE_HOST` in `.env` and run `make forge-restart`.

## 2. Add the service to Claude Code (game computer)

The token is the `FORGE_TOKEN=` line in `.env` on the asset computer. Copy it by hand or over SSH; don't paste it into chats or tickets.

```bash
claude mcp add --transport http forge-assets http://192.168.0.217:8765/mcp \
  --header "Authorization: Bearer <FORGE_TOKEN from .env>"
```

Then, in Claude Code, run `/mcp`; `forge-assets` should be listed as connected. Ask it to call `service_status`.

## 3. The web page

Open `http://192.168.0.217:8765/ui/` from the asset computer or the game computer, and paste the same token. The page has three tabs:
- **Generate:** a form for new images, plus reference uploads.
- **History:** every job, from you or the assistant, with its state, errors and thumbnails.
- **Library:** every version, with a preview, prompt, seed, models, downloads, and Approve / Reject.

The token is kept only for that browser tab.

## Files over HTTP

Both need the same `Authorization: Bearer` header:

- `GET http://192.168.0.217:8765/files/{name}/{version}/{file}` downloads a file, for example `/files/rivet-beetle/v001/transparent.png`.
- `PUT http://192.168.0.217:8765/references/{name}` uploads a reference image: PNG, WebP or JPEG, 20 MB at most. The service checks the actual contents of the file, not its extension.

```bash
curl -H "Authorization: Bearer $FORGE_TOKEN" -o beetle.png http://192.168.0.217:8765/files/rivet-beetle/v001/transparent.png
curl -H "Authorization: Bearer $FORGE_TOKEN" -T sketch.png http://192.168.0.217:8765/references/teo-sketch
```

Traffic on the home network isn't encrypted. That's fine on a trusted network. If you don't trust it, set `FORGE_HOST=127.0.0.1` and reach the service through an SSH tunnel instead.
