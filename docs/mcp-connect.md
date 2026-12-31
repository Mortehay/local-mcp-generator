# Connecting another computer to Forge Assets

Forge Assets runs on the **asset computer** (`FORGE_HOST`, now `192.168.0.217`). The **other computer** is the one you work on with Claude Code (now `192.168.0.247`). It reaches the service over the home network. To connect several, repeat the steps for each.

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
3. Run the `claude mcp add` step again on the other computer.

The old token stops working at once.

## 2. Open the port for the other computer (asset computer)

**Is the firewall on?** Check with `make firewall-status`. When it's off, there is nothing to open, though the service still checks addresses itself.

**With the firewall helper (recommended):** run `make firewall-install` once on the asset computer. It asks for your password. After that, the web page's **Admin** tab has a **Firewall** section: turn the firewall on, and choose who may reach each port: nobody, the computers in the Admin lists, or the whole home network. That covers the service, the fake camera, SSH and vision-service. "Computers in the lists" follows the lists by itself, so a computer you let in also gets through the firewall. `make firewall-log` shows what the helper did last.

**Without the helper,** open the port for each computer by hand:

```bash
make firewall-allow IP=192.168.0.247
```

This runs `sudo ufw allow from 192.168.0.247 to any port 8765 proto tcp comment 'forge-assets'`. It asks for your password and then shows the rules for port 8765. Before running anything, it refuses:
- a missing IP;
- a public or loopback address.

It also warns you if the service doesn't allow the IP yet: it isn't in the `.env` lists or the Admin tab.

Related commands:

| Do | Command |
|---|---|
| See the current rules for the port | `make firewall-status` |
| Close the port for a computer | `make firewall-remove IP=192.168.0.247` |
| Print the commands for every address in the `.env` lists | `make firewall-help` |

Two layers protect the service:
- the firewall lets only the listed computers reach port 8765;
- the service itself refuses any address it doesn't allow, even if the firewall lets it through.

**To add another computer,** use the web page's **Admin** tab on the asset computer (see [Admin tab](#admin-tab) below):
1. Add its IP address or computer name to "MCP and web page".
2. Run the `make firewall-allow IP=…` command the tab shows.

The `.env` lists `MCP_RECEIVERS` and `WEB_RECEIVERS` still work as a fixed base: the Admin tab shows them but can't remove them. Changing them needs `make forge-restart`.

Never open port 8188. ComfyUI has no login and listens on `127.0.0.1` only.

Reserve `192.168.0.217` for the asset computer in your router, so it doesn't change. If it does change, update `FORGE_HOST` in `.env` and run `make forge-restart`.

## 3. Add the service to Claude Code (other computer)

**Option A:** on the asset computer, run:

```bash
make mcp-command
```

It prints the full command with the address and token filled in. Copy it to the other computer by hand or over SSH, and run it there. The token appears on screen, so clear the terminal afterwards if others can see it.

**Option B:** type it yourself on the other computer, replacing `<FORGE_TOKEN>` with the value from step 1:

```bash
claude mcp add --transport http forge-assets http://192.168.0.217:8765/mcp \
  --header "Authorization: Bearer <FORGE_TOKEN>"
```

**Option C: a `.mcp.json` file in your project.** Use this when you want the server set up for everyone who opens the project's repository in Claude Code, or just want it in a file instead of a command.

Create `.mcp.json` in the root of your project on the other computer:

```json
{
  "mcpServers": {
    "forge-assets": {
      "type": "http",
      "url": "http://192.168.0.217:8765/mcp",
      "headers": {
        "Authorization": "Bearer ${FORGE_TOKEN}"
      }
    }
  }
}
```

**The token is not in the file.** Claude Code replaces `${FORGE_TOKEN}` with the environment variable of the same name when it starts. So `.mcp.json` can be committed to the project's repository safely. Set the variable on the other computer, for example in `~/.bashrc` or `~/.zshrc`:

```bash
export FORGE_TOKEN='paste the value from FORGE_TOKEN= in .env on the asset computer'
```

Then open a new terminal, so the variable is loaded, and start Claude Code in your project. Claude Code asks once whether to trust servers from a project's `.mcp.json`; answer yes for `forge-assets`.

Never write the real token into `.mcp.json`. If you did, and committed it, change the token as described in step 1.

What the parts mean:

| Part | Meaning |
|---|---|
| `--transport http` | Streamable HTTP, the way MCP works over a network |
| `forge-assets` | The name Claude Code shows for this server |
| `http://192.168.0.217:8765/mcp` | `FORGE_HOST`, `FORGE_PORT` and the MCP path |
| `--header "Authorization: Bearer …"` | Sends the token with every request |

The same parts appear in `.mcp.json` as `type`, the `mcpServers` key, `url` and `headers`.

Which option to use:

| Option | Stored where | Shared with the project's repository |
|---|---|---|
| A or B (`claude mcp add`) | your Claude Code settings on the other computer, current project only | no |
| A or B with `--scope user` | your Claude Code settings, all projects | no |
| C (`.mcp.json`) | your project's root folder | yes, without the token |

**Check it:**
1. In Claude Code on the other computer, run `/mcp`. `forge-assets` should be listed as connected.
2. Ask: *"Call service_status on forge-assets."* It should report ComfyUI running and the RTX 3060.
3. Ask for an image, for example: *"Generate a creature named rivet-beetle: a dog-sized beetle built from riveted brass plates, facing left, transparent background. Show me the preview when it's done."*
4. For more varied results from a short idea, ask for *"two versions with imagine on"*, or ask Claude to call `expand_prompt` first and show you the long prompts. To keep your project's world in one place, ask it to store lore with `lore_write`, or to write new lore with `lore_imagine`.
5. For animated sprites, ask for *"a sprite set from grimli@v001, walking south-east"*. Claude draws the view first and waits for you to approve it, then animates it.

More things to ask, for every part of the service: [prompt examples](prompt-examples.md).

**If it fails:**

| Symptom | Likely cause |
|---|---|
| Connection refused or timed out | The firewall blocks the port: on the asset computer, open it in the web page's Admin tab, Firewall section, or with step 2 if the helper isn't installed. Or the service is stopped (`make forge-up`) |
| `401` | Wrong token, or extra spaces or quotes around it |
| `403` | The other computer's address isn't allowed: add it in the Admin tab under "Let in a computer", or in `MCP_RECEIVERS`. Or its address changed. The error message names the address the service saw |
| "ComfyUI is not running" | Run `make comfy-up` on the asset computer |
| "The text model server is not running" | Run `make forge-up` on the asset computer; `make llm-status` shows it |
| "The text model is busy" | A lore job or another long prompt is using it; try again in a few minutes |
| The fake camera times out | The firewall blocks ports 8554 and 8888: open the fake camera in the Admin tab's Firewall section |
| The fake camera answers `401` | The viewer's IP isn't in the camera's list: add it to `MCP_RECEIVERS` or `WEB_RECEIVERS`, or start it with `make cam-up CAM_READERS=…` |

Run `make forge-logs` on the asset computer to see each request with its address and status. The token is never logged.

## 4. The web page

Open `http://192.168.0.217:8765/ui/` on the asset computer or the other computer, and paste the token. `make forge-url` prints the address.

**To open the page from another device,** such as a laptop or phone, without giving it MCP:
1. In the Admin tab, add its address or name to "Web page only".
2. Run the `make firewall-allow IP=…` command the tab shows.
3. Open the page on that device and paste the token.

The two lists work like this:

| List (Admin tab / `.env`) | Web page, its actions, file downloads and uploads | MCP (`/mcp`) |
|---|---|---|
| "MCP and web page" / `MCP_RECEIVERS` | yes | yes |
| "Web page only" / `WEB_RECEIVERS` | yes | no, refused with `403` |

Both still need the token. The page can do everything MCP can (generate, review, mirror), so only list devices you trust.

Give each device a fixed address in your router, or add it by computer name. If its address changes, the service refuses it until you update the list. The page has these tabs:
- **Generate:** forms for new images and maps, plus reference uploads. Under each prompt, **Expand** shows long prompts written from yours to pick from, **Imagine** writes a different one for every version, and **Use lore** lets the lore shape them.
- **Audio:** voice, sound effects, music and the mixer. **Shows:** videos where pictures change with a story.
- **3D:** make a 3D model from a prompt or a picture, turn finished ones around, and download them as GLB, or as STL for a 3D printer.
- **Sprites:** animated characters, as a grid of actions and directions, and vehicles as still views. Click an empty cell to fill it, or a picture to approve, reject or redo it. **Sheet** and **JSON** download the approved animations of an action.
- **Queue:** a live timeline of waiting and running jobs.
- **Actions:** everything that made or changed something, and where it came from.
- **History:** every job, from you or the assistant, with its state, errors and thumbnails.
- **Library:** every version, with a preview, prompt, seed, models, downloads, and Approve / Reject. The automatic check says on each version what it found and why; you can filter by it. Actions, History and Library have a search box and show 30 rows a page; you can choose another number below the list.
- **Lore:** your project's world, one entry each: write and edit entries, or let the big text model imagine a new one that fits.
- **Usage:** card time, runs, model loads and output, per model, per computer and per day, and the tokens the text models read and wrote. It also explains what each model is used for, and what else it could do.
- **Settings:** the [concept](concepts.md), or style, that everything is made in. It counts for everyone, and needs no admin password.
- **Admin:** who may use the service, and the rules of the automatic check; see below.

The token is kept only for that browser tab.

### Admin tab

The Admin tab decides who may use the service. It works only on the asset computer itself, and needs a second password: `ADMIN_TOKEN` in [.env](../.env). `make token` creates it. A laptop that has the normal token still can't change who is allowed.

Changes apply at once, with no restart. A person needs two things: a token, and a computer that is in one of the address lists.

**Tokens.** Under **Give a person access**, type a name and choose "MCP and web page" or "Web page only". You can add their computer in the same form.
- The new token is shown once, with a **Copy** button and a ready command for Claude Code. The service keeps only a fingerprint of it (SHA-256, in `data/forge/tokens.json`), so nobody can look it up later.
- **Regenerate** makes a new token for that person. **Revoke** takes their access away. In both cases the old token stops working at once.
- Revoking a token leaves the person's computer in the address list. Remove it there too if nobody else uses it.
- The Actions and History tabs show whose token was used. Work done with the main token shows only the computer's address.
- The main token, `FORGE_TOKEN` in `.env`, keeps working next to these. It can only be changed in `.env`.

**Addresses.** There are three lists.

| List | What it allows |
|---|---|
| MCP and web page | Computers that may use MCP and the web page |
| Web page only | Computers that may use the web page, its API and files, but not MCP |
| Names this service is reached by | Names other than `192.168.0.217` that may appear in the address, for example `forge.home` if your router gives the asset computer that name |

The first two lists take IP addresses or computer names, for example `game-pc.lan`:
- A name is looked up every minute. The service then allows the home-network addresses it points to.
- A name that points to a public address is refused.
- `.local` names usually can't be looked up from inside Docker. Use your router's DNS names instead.

The firewall only takes IP addresses. For each address, the tab shows the `make firewall-allow IP=…` command to run once on the asset computer. If a name starts pointing to a new address, run the command again for that address.

Entries added in the tab are kept in `data/forge/access.json`. Entries from `.env` and the built-in ones are shown, but can only be changed in `.env`.

### Check rules

**Automatic check: limits and explanations**, at the bottom of the Admin tab, is a JSON with one entry per thing that is checked. For example:

```json
"cut_off": {
  "about": "Cutouts: percent of a picture side that the subject runs into.",
  "on": true,
  "warn": 2,
  "bad": 15,
  "text": "The subject is cut off at the {side} edge, along {value}% of that side.",
  "passed": "the whole subject is in the picture"
}
```

| Part | What it does |
|---|---|
| `about` | Says what the number means. Changes nothing. |
| `on` | `false` turns this rule off. |
| `warn`, `bad` | The limits for "worth a look" and "clearly wrong". `null` means never. |
| `text` | The explanation when a limit is reached. `{value}` becomes the measured number. |
| `passed` | The words used when it is fine. Leave it empty to say nothing. |

**Save** applies to the whole library at once, without measuring again, and shows how many versions now have each verdict. Mistakes such as an unknown name or a wrong limit are refused with the reason, and nothing changes. An entry you leave out gets its default. **Set default** puts everything back. Your rules are kept in `data/forge/check-rules.json`.

### Pausing one project

When several projects share the graphics card, one can be put on hold so the others go first. The service has to know whose jobs are whose, so first add each project as a *task giver*: by how its asset names start (such as `sg-`), or by whose personal token asked. Everybody not listed is `others`.

Do it in the **Queue** tab under *Task givers*, or ask Claude:

> Add Space Game as a task giver; its asset names start with sg-. Then pause it.

- **On hold:** its waiting jobs and any new ones are kept, also over a restart. Whoever sent them is told that the project is paused.
- **Not stopped:** the job already running is finished. To stop it as well, cancel it.
- **Resuming** lets its jobs run again in the order they had.
- **Fair shares:** each task giver has its own place in the queue, so two projects on one computer take turns.
- Things that don't wait in the queue, such as mixing sound or writing a prompt, still work while paused.

Everyone with a token can pause and resume. The tools tell Claude to do it only when the owner asks, but nothing blocks it.

## 5. Files over HTTP

Both need the same `Authorization: Bearer` header:

- `GET http://192.168.0.217:8765/files/{name}/{version}/{file}` downloads a file, for example `/files/rivet-beetle/v001/transparent.png`.
- `PUT http://192.168.0.217:8765/references/{name}` uploads a reference image: PNG, WebP or JPEG, 20 MB at most. The service checks the file's actual contents, not its extension.

```bash
curl -H "Authorization: Bearer $FORGE_TOKEN" -o beetle.png http://192.168.0.217:8765/files/rivet-beetle/v001/transparent.png
curl -H "Authorization: Bearer $FORGE_TOKEN" -T sketch.png http://192.168.0.217:8765/references/teo-sketch
```

Traffic on the home network isn't encrypted. That's fine on a trusted network. If you don't trust it, set `FORGE_HOST=127.0.0.1` and reach the service through an SSH tunnel instead.
