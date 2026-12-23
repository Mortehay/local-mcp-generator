# Build prompt: Forge Assets, a local MCP service for game art and sound

You are a senior engineer working on the computer that will run this service. Build it from start to finish by following this document. You don't have access to the game's repository, so everything you need is here.

## 1. What you are building

**Forge Assets** is a small service on this computer that makes images, maps, sound effects and music for a game. An AI assistant on another computer on the same home network calls it through MCP (the standard way for assistants to use outside tools).

```
Game computer                         This computer
AI assistant  --- MCP over HTTP --->  Forge Assets  --->  ComfyUI (127.0.0.1:8188)
              <-- files over HTTP --       |                     |
                                      asset library          RTX 3060
```

**The game:** *Forge & Fender: Dark Realm Car Service*. Players run a dark-fantasy car workshop, hunt creatures made of car parts, and use the parts to repair cursed cars. The look is hand-inked, with brass, stone and glowing runes. The owner wants to be able to sell it, so **every model must allow commercial use of what it makes**.

**This computer:** 48 GB RAM and an NVIDIA RTX 3060 with 12 GB of video memory. The owner already makes good images on it. Find out how before you install anything.

### Why not use a ready-made ComfyUI MCP server?

They exist, but they let the caller install add-ons, download models and run any workflow. This service offers only the few jobs the game needs, and it records how each file was made. You may read those projects for ideas. Check their licences before copying code.

### Not included

Video, voices, 3D, training models, cutting characters into moving parts, a web page for browsing results, and access from the internet.

## 2. Rules

**Stop and ask the owner before you:**

- install or change graphics drivers, CUDA or system packages
- change, update or move an existing ComfyUI installation
- download models, giving the total size and the free disk space
- accept a licence or create an account; the owner does this personally
- open a firewall port
- delete anything you did not create

**Always:**

- Work in a new folder and a new git repository. Commit locally after each stage. Don't push anywhere.
- Keep tokens in a `.env` file that git ignores.
- Check facts in this document marked *(check)*. They were not confirmed when it was written.
- Report honestly. If something failed or was skipped, say so.

## 3. Models

Look at what is already installed first. If the owner's current image model allows commercial use and can follow reference images, keep it.

| Job | Model | Notes |
|---|---|---|
| Images and maps | FLUX.2 klein 4B, distilled, fp8 | Apache 2.0. ComfyUI's docs list 8.4 GB of video memory. Can edit and use several reference images. Use the 4B model; the 9B model is non-commercial |
| Music | ACE-Step 1.5 turbo, all-in-one file | MIT. File: `ace_step_1.5_turbo_aio.safetensors` in `models/checkpoints`. The larger XL version needs 12 GB or more even with memory-saving tricks, so don't start with it |
| Sound effects | Stable Audio 3 small-sfx | Free for businesses under $1M yearly revenue. The owner must accept the terms on Hugging Face and register with Stability AI. Up to 2 minutes per sound. File name and memory use *(check)* |
| Background removal | A model with a commercial licence, such as BiRefNet *(check)* | Do not use BRIA RMBG weights without a paid licence *(check)* |

Do not use MusicGen or AudioGen. Their weights are licensed for non-commercial use only.

Useful pages:

- https://docs.comfy.org/tutorials/flux/flux-2-klein
- https://docs.comfy.org/tutorials/audio/ace-step/ace-step-v1-5
- https://docs.comfy.org/tutorials/audio/stable-audio/stable-audio-3
- https://docs.comfy.org/development/comfyui-server/comms_routes
- https://stability.ai/license

Known gaps:

- The ComfyUI page for ACE-Step doesn't explain how to get music without singing. Find a method that works and test it on at least five tracks.
- ComfyUI doesn't support ACE-Step's repaint feature, which regenerates part of a track. Don't plan around it.

## 4. Technology

- TypeScript, Node.js 22 or newer, pnpm, and the official MCP TypeScript SDK with its Streamable HTTP transport.
- Zod to check every input.
- ComfyUI's HTTP API for generation: `POST /prompt`, `GET /history/{id}`, `GET /view`, `POST /upload/image`, `POST /interrupt`, `POST /free`.
- `ffmpeg` for audio and `sharp` for images.
- One saved workflow file per job type, in ComfyUI's API format. The service fills in named values such as prompt, seed and size. It never accepts a workflow from the caller.

A Python helper is fine where a model needs one, such as background removal.

## 5. How jobs run

- Every `generate_*` tool returns a job id at once. The caller then checks `job_get`.
- One job runs at a time, in the order received. Unload the previous model when the next job needs a different one.
- States: `queued`, `running`, `processing`, `done`, `failed`, `cancelled`.
- Jobs are stored on disk. After a restart, queued jobs continue, and a job that was running is marked `failed` with a clear reason.
- If memory runs out, free the models and retry once. Then fail with a message that says what to change.
- If ComfyUI is not running, tools say so plainly.
- Time limit per job: 15 minutes, configurable.

## 6. Tools

Names are lower-case with dashes, such as `rivet-beetle` or `forge-theme`. If no seed is given, choose one and record it.

| Tool | Inputs | Result |
|---|---|---|
| `service_status` | none | ComfyUI state, graphics card, free memory and disk, models found, queue length |
| `generate_image` | `name`, `kind`, `prompt`, `avoid?`, `references?` (up to 4), `width`, `height`, `count` (1-8), `seed?`, `transparent?`, `useHouseStyle` (default true) | job id |
| `generate_map` | See section 7 | job id |
| `generate_sound` | `name`, `prompt`, `seconds` (0.2-30), `count` (1-8), `seed?`, `loop?` | job id |
| `generate_music` | `name`, `prompt`, `seconds` (10-240), `bpm?`, `key?`, `count` (1-4), `seed?`, `loop?` | job id |
| `job_get` | `jobId` | State, progress, error, versions made |
| `job_list` | `state?`, `limit?` | Recent jobs |
| `job_cancel` | `jobId` | Final state |
| `asset_list` | `type?`, `kind?`, `status?`, `search?` | Names, versions, status |
| `asset_get` | `name`, `version` | Its record, download links, and a preview |
| `asset_review` | `name`, `version`, `status` (`approved` or `rejected`), `note?` | Updated record |

- `kind` is one of `character`, `creature`, `prop`, `vehicle`, `icon`, `background`, `story-panel`, `portrait`.
- `asset_get` returns pictures as a small image the assistant can see, at most 768 px. For audio it returns a waveform picture plus length, loudness and peak level. The assistant can't judge how audio sounds; the owner does that.
- `asset_review` records the owner's decision. Say in its description that the assistant must not approve anything unless the owner has.
- A new generation never overwrites an old version.

### File transfer

Large files don't go through MCP messages.

- `GET /files/{name}/{version}/{file}` downloads a file.
- `PUT /references/{name}` uploads a PNG, WebP or JPEG reference, 20 MB at most. Check the actual contents, not just the extension.

Both need the same token as MCP.

### House style

Keep this in a text file so the owner can edit it. It is added to image prompts unless `useHouseStyle` is false:

> hand-inked dark-fantasy game illustration, bold uneven ink outlines, painted shading, warm brass and forge-amber light against cold blue-grey stone, cyan rune glow, worn metal, readable silhouette, no text, no logo

For `character` and `creature`, also add: *three-quarter side view, full body in frame, limbs separate from the body, plain flat grey background.*

## 7. Maps

The game needs a world map, region maps and hunt-path pictures. Players click on places, so the picture must match known positions. The game draws all names and markers itself. **Maps must contain no writing.**

`generate_map` takes:

```json
{
  "name": "world-map",
  "kind": "world",
  "prompt": "aged parchment map of a dark fantasy realm",
  "width": 1536,
  "height": 1024,
  "areas": [
    { "id": "clockwork-caves", "shape": "ellipse", "x": 0.22, "y": 0.25, "rx": 0.13, "ry": 0.12, "description": "rocky hills with a glowing cave mouth" }
  ],
  "places": [
    { "id": "forge", "x": 0.48, "y": 0.52, "description": "small stone workshop with a chimney" }
  ],
  "paths": [
    { "id": "forge-to-caves", "points": [[0.48, 0.52], [0.36, 0.41], [0.24, 0.30]], "description": "dirt road" }
  ],
  "count": 4
}
```

`kind` is `world`, `region` or `hunt-path`. Positions run from 0 to 1, from the top-left corner. Areas can also be a `polygon` with `points`.

1. Draw the layout as a plain guide picture: coloured areas, lines for paths, dots for places.
2. Use the guide as a reference image, with a prompt built from the descriptions.
3. Save the art, the guide, the layout as `layout.json`, and an `overlay.png` that draws the layout over the art.

The overlay shows whether the art matches the layout. Reference images may not hold positions closely enough. If fewer than half the results have every place within 5% of the picture's width, try a control model with a commercial licence and report what you found.

## 8. Finishing files

| Type | Keep | Also produce |
|---|---|---|
| Image | Original PNG | WebP; if `transparent`, a PNG with a clean transparent background, trimmed with 16 px of space |
| Map | Original PNG | WebP, guide, overlay, `layout.json` |
| Sound | Original WAV | OGG and MP3, silence trimmed from both ends, peak at -1 dB |
| Music | Original WAV | OGG and MP3, loudness -16 LUFS, peak at or below -1 dB |

With `loop`, blend the end into the start and also save a test file that plays the loop three times. OGG is the file to loop in the game, because MP3 adds a small gap.

## 9. Library and records

```
library/
  images/rivet-beetle/v001/   original.png  final.webp  record.json
  maps/world-map/v001/
  sounds/wrench-hit/v001/
  music/forge-theme/v001/
```

Each `record.json` holds: name, type, kind, version, status (`new`, `approved`, `rejected`), note, full prompt as sent, seed, size or length, reference file hashes, model file names and hashes, model licence, workflow file and its hash, creation time, and time taken.

The same record on the same computer should be enough to make the file again. Test this once per type and report any that don't match.

## 10. Safety

- ComfyUI listens on `127.0.0.1` only. It has no login of its own.
- Forge Assets listens on this computer's home network address, port `8765`, both configurable. Never on a public address, and never through a tunnel or router port.
- Every request needs `Authorization: Bearer <token>`. Create a random token of at least 32 bytes on first setup. Refuse to start without one.
- Check the `Origin` header as the MCP specification requires.
- Ask the owner for the game computer's address, and allow only that address through the firewall.
- Build file paths only from checked names, and confirm the result is inside the library.
- Run `ffmpeg` and helpers with argument lists, never through a shell string.
- Don't write the token to logs.

Traffic on the home network is not encrypted. That is acceptable on a trusted network. If the owner doesn't trust it, listen on `127.0.0.1` and use an SSH tunnel.

## 11. Build in this order

Finish and check each stage before the next. Give the owner a short report after each one.

| Stage | Work | Done when |
|---|---|---|
| **0. Look** | System, card, drivers, disk, existing ComfyUI, current image model and its licence | The owner has a short report and has approved the downloads |
| **1. By hand** | Get one image, one sound and one music track from ComfyUI without the service. Save the workflows | All three files exist; peak memory and time are written down |
| **2. Images** | Service, token, queue, `generate_image`, job and asset tools, file transfer | A second computer can request, preview and download an image |
| **3. Audio** | `generate_sound`, `generate_music`, finishing, loops | Five effects and one looped track are ready for the owner to hear |
| **4. Maps** | `generate_map` with guide and overlay | Four versions of the example map, with alignment reported |
| **5. Finish** | Start at boot, README, backup instructions, all tests | Section 12 passes |

## 12. Final checks

Automatic tests, using a fake ComfyUI so they run without the graphics card:

- [ ] Requests with no token or a wrong token are refused
- [ ] Bad names, such as `../x`, are refused by every tool and file address
- [ ] Jobs run one at a time and survive a restart
- [ ] ComfyUI being off gives a clear message
- [ ] A new version never replaces an old one
- [ ] An uploaded file that only pretends to be an image is refused

On the real card:

- [ ] Ten jobs in a row, mixing all types, finish without running out of memory
- [ ] The Rivet Beetle below comes out with a clean transparent background
- [ ] Five music tracks contain no singing
- [ ] ComfyUI can't be reached from the other computer

Test prompts:

- **Creature, `rivet-beetle`:** a dog-sized beetle built from riveted brass plates and a car's gear housing, headlight eyes glowing cyan, legs spread, standing, facing left
- **Character, `teo`:** a young car mechanic with messy brown hair and brass goggles, leather apron, holding a large wrench with cyan runes, standing ready, facing right
- **Sound, `wrench-hit`:** heavy steel wrench striking a hollow brass shell, short metallic clang with a brief spark crackle, 0.8 seconds
- **Sound, `stagger`:** clockwork gears grinding to a halt, spring snapping loose, 1.2 seconds
- **Music, `forge-theme`:** slow warm dark-fantasy workshop theme, low strings, soft hammered dulcimer, distant anvil rhythm, instrumental, 75 bpm, 90 seconds, loop
- **Music, `battle-theme`:** tense clockwork battle music, driving percussion made of metal and gears, low brass, instrumental, 120 bpm, 90 seconds, loop

## 13. What to hand back

Give the owner one message with:

1. The service address, and the command to connect from the game computer. For Claude Code it looks like this *(check the current syntax)*:
   `claude mcp add --transport http forge-assets http://<address>:8765/mcp --header "Authorization: Bearer <token>"`
   Tell the owner where to find the token instead of printing it.
2. A table of models used, with version, licence, peak memory and time per file.
3. Test results, including anything that failed or was not tested.
4. What the owner still has to do, such as registering with Stability AI.

Start with stage 0. Don't install or download anything until the owner has answered your report.
