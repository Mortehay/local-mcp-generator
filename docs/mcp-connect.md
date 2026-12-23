# Connecting the game computer to Forge Assets

Forge Assets runs on the **asset computer** (`FORGE_HOST`, now `192.168.0.217`). The **game computer** (now `192.168.0.247`) reaches it over the home network.

All `make` commands run on the asset computer, from the project root.

## 1. Where the token comes from

The service checks one secret token on every request: MCP, file downloads, uploads and the web page.

- **Created by:** `make token`, once, on the asset computer. It's 32 random bytes, written as 43 letters, digits, `-` and `_`.
- **Stored in:** the `.env` file in the project root on the asset computer, on the line `FORGE_TOKEN=…`. Git ignores `.env`, so the token never goes into the repository.
- **To see it:** open `.env` in your editor, or run this on the asset computer:
  ```bash
  grep '^FORGE_TOKEN=' .env | cut -d= -f2
  ```
- **To get the whole connect command with the token filled in:** run `make mcp-command` (step 3).

Keep it secret. Anyone on your network with the token can generate and download assets. Don't paste it into chats, tickets, screenshots or commits.

**To change the token:**
1. Delete the `FORGE_TOKEN=` line from `.env`.
2. Run `make token`, then `make forge-restart`.
3. Run the `claude mcp add` step again on the game computer.

The old token stops working at once.

## 2. Open the port for the game computer (asset computer)

```bash
make firewall-allow IP=192.168.0.247
```

This runs `sudo ufw allow from 192.168.0.247 to any port 8765 proto tcp comment 'forge-assets'`. It asks for your password and then shows the rules for port 8765. Before running anything, it refuses:
- a missing IP;
- a public or loopback address.

It also warns you if the IP isn't in `MCP_RECEIVERS`.

Related commands:

| Do | Command |
|---|---|
| See the current rules for the port | `make firewall-status` |
| Close the port for a computer | `make firewall-remove IP=192.168.0.247` |
| Print the commands for every address in `MCP_RECEIVERS` | `make firewall-help` |

Two layers protect the service:
- the firewall lets only the listed computers reach port 8765;
- the service itself refuses any address that isn't in `MCP_RECEIVERS` in [.env](../.env), even if the firewall lets it through.

**To add another computer:**
1. Add its address to `MCP_RECEIVERS`, separated by a comma: `MCP_RECEIVERS=192.168.0.247,192.168.0.250`.
2. Run `make forge-restart`.
3. Run `make firewall-allow IP=192.168.0.250`.

Never open port 8188. ComfyUI has no login and listens on `127.0.0.1` only.

Reserve `192.168.0.217` for the asset computer in your router, so it doesn't change. If it does change, update `FORGE_HOST` in `.env` and run `make forge-restart`.

## 3. Add the service to Claude Code (game computer)

**Option A:** on the asset computer, run:

```bash
make mcp-command
```

It prints the full command with the address and token filled in. Copy it to the game computer by hand or over SSH, and run it there. The token appears on screen, so clear the terminal afterwards if others can see it.

**Option B:** type it yourself on the game computer, replacing `<FORGE_TOKEN>` with the value from step 1:

```bash
claude mcp add --transport http forge-assets http://192.168.0.217:8765/mcp \
  --header "Authorization: Bearer <FORGE_TOKEN>"
```

What the parts mean:

| Part | Meaning |
|---|---|
| `--transport http` | Streamable HTTP, the way MCP works over a network |
| `forge-assets` | The name Claude Code shows for this server |
| `http://192.168.0.217:8765/mcp` | `FORGE_HOST`, `FORGE_PORT` and the MCP path |
| `--header "Authorization: Bearer …"` | Sends the token with every request |

Add `--scope user` to make it available in all your projects on the game computer. Without it, it's added for the current project only.

**Check it:**
1. In Claude Code on the game computer, run `/mcp`. `forge-assets` should be listed as connected.
2. Ask: *"Call service_status on forge-assets."* It should report ComfyUI running and the RTX 3060.
3. Ask for an image, for example: *"Generate a creature named rivet-beetle: a dog-sized beetle built from riveted brass plates, facing left, transparent background. Show me the preview when it's done."*

**If it fails:**

| Symptom | Likely cause |
|---|---|
| Connection refused or timed out | Firewall rule missing (step 2), or the service is stopped (`make forge-up`) |
| `401` | Wrong token, or extra spaces or quotes around it |
| `403` | The game computer's address isn't in `MCP_RECEIVERS`, or its address changed |
| "ComfyUI is not running" | Run `make comfy-up` on the asset computer |

Run `make forge-logs` on the asset computer to see each request with its address and status. The token is never logged.

## 4. The web page

Open `http://192.168.0.217:8765/ui/` on the asset computer or the game computer, and paste the token. `make forge-url` prints the address. The page has three tabs:
- **Generate:** a form for new images, plus reference uploads.
- **History:** every job, from you or the assistant, with its state, errors and thumbnails.
- **Library:** every version, with a preview, prompt, seed, models, downloads, and Approve / Reject.

The token is kept only for that browser tab.

## 5. Files over HTTP

Both need the same `Authorization: Bearer` header:

- `GET http://192.168.0.217:8765/files/{name}/{version}/{file}` downloads a file, for example `/files/rivet-beetle/v001/transparent.png`.
- `PUT http://192.168.0.217:8765/references/{name}` uploads a reference image: PNG, WebP or JPEG, 20 MB at most. The service checks the file's actual contents, not its extension.

```bash
curl -H "Authorization: Bearer $FORGE_TOKEN" -o beetle.png http://192.168.0.217:8765/files/rivet-beetle/v001/transparent.png
curl -H "Authorization: Bearer $FORGE_TOKEN" -T sketch.png http://192.168.0.217:8765/references/teo-sketch
```

Traffic on the home network isn't encrypted. That's fine on a trusted network. If you don't trust it, set `FORGE_HOST=127.0.0.1` and reach the service through an SSH tunnel instead.
