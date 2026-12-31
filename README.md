<p align="center"><img src="service/ui/favicon-192.png" width="128" alt="Forge Assets icon: a brass gear with glowing runes"></p>

# Forge Assets

A local service that makes pictures, maps, sprites, 3D models, sound, music, speech and story shows for games, apps, websites and other projects. It runs on one computer with a graphics card, the *asset computer* (here an RTX 3060 12 GB), and generates through ComfyUI. Claude Code on your other computers calls it over MCP. A web page offers nearly all the same actions.

**You choose the style.** Pictures, maps and 3D models follow a **concept**: a set of short texts for the project's world and look. There are 97 ready-made ones in ten groups, such as anime, comic book, steampunk, stained glass, low poly, realistic photo and card games, plus Blank, which adds nothing.

- **For everyone:** click a preview picture in the web page's **Settings** tab, then **Use this concept**. It works at once.
- **For one form, one request or one project:** pick another concept in the image, map or 3D model form, or name it to Claude: *"with the anime concept"*. Nobody else is affected. See [Ask for a specific concept](#ask-for-a-specific-concept).
- **Your own:** write one in Settings, let a text model draft it from a sentence, or ask Claude to create it. The presets themselves are in [config/concepts.json](config/concepts.json).

The guide is [docs/concepts.md](docs/concepts.md).

### Ask for a specific concept

A request that names no concept gets the one in use for everyone. To get another one, name it by its short name, such as `card-fantasy-battle`:

| Where | How |
|---|---|
| **Claude, one request** | *"Generate a character named ember-knight, 768 × 1024, with the forge-assets concept card-fantasy-battle."* |
| **Claude, a whole project** | Put this line in the project's `CLAUDE.md`: `Use the forge-assets concept card-fantasy-battle in every forge-assets request that takes a concept.` |
| **Web page** | In the image, map or 3D model form, click the concept above the prompt and pick another. It counts for that form only. |
| **Your own program** | Send `"concept": "card-fantasy-battle"` with the request ([example](docs/concepts.md#from-your-own-program)). |

The short names are in [docs/concepts.md](docs/concepts.md#choose-a-concept), or ask Claude: *"List the forge-assets concepts for card games."* A name that doesn't exist is refused with the list of names, so a typing mistake never gives you the wrong style. Sprites, speech, mixes and shows take no concept: a sprite looks like the picture it starts from.

Everything runs in Docker. Nothing is installed on the host apart from Docker and the NVIDIA container toolkit.

## Examples

All made by this service on the RTX 3060. The first two sections show different concepts; the rest were made for a dark-fantasy game, with its preset. The pictures under Images are versions the owner approved, shown at 256 px; the originals are 1024 px.

### One prompt, 98 styles

The preview pictures from the web page: the same two prompts, "a delivery courier carrying a backpack" and "a small delivery van parked on a street", with the same seed. Only the concept differs. These are test pictures, not reviewed by the owner.

![A courier and a van drawn in each of the 98 concepts, from Blank to Tarot card](docs/examples/concept-presets.webp)

### A style of your own, from one sentence

The big text model wrote this concept from *"a calm puzzle game about lighthouses on a cold coast, painted in gouache, muted blues and warm lamp light"*. Everything made with it matches:

![A lighthouse keeper, a fishing boat, a lighthouse at dusk and a coast map in the same painted style](docs/examples/concept-own.webp)

How to choose or make one: [docs/concepts.md](docs/concepts.md).

### Images

| Grimli, character | Teo, character | Wick, character | Gargi, character |
|---|---|---|---|
| ![Grimli, a dwarf blacksmith with a hammer](docs/examples/grimli.webp) | ![Teo, a young mechanic with a wrench](docs/examples/teo.webp) | ![Wick, a lantern-bearer in a long coat](docs/examples/wick.webp) | ![Gargi, a small stone gargoyle imp](docs/examples/gargi.webp) |

| Rivet beetle, creature | Scrap spider, creature | Clockwork golem, creature | Ironhorn beast, creature |
|---|---|---|---|
| ![A brass beetle with glowing eyes](docs/examples/rivet-beetle.webp) | ![A spider made of scrap metal](docs/examples/scrap-spider.webp) | ![A golem built from gears and pipes](docs/examples/clockwork-golem.webp) | ![An iron-plated boar with curved horns](docs/examples/ironhorn-beast.webp) |

| Bell wagon, vehicle | Grimli, portrait | Wick, portrait | Engine bay, background |
|---|---|---|---|
| ![An old wooden wagon-car with a bell](docs/examples/bell-wagon.webp) | ![Portrait of Grimli](docs/examples/portrait-grimli.webp) | ![Portrait of Wick](docs/examples/portrait-wick.webp) | ![The open engine bay of the bell wagon](docs/examples/repair-bell-wagon.webp) |

| World map, from a layout | Transparent cutout (`transparent.png`) |
|---|---|
| ![A world map with a mine, a volcano, a village and a lake](docs/examples/world-map.webp) | ![Grimli with the background removed](docs/examples/grimli-transparent.webp) |

Maps carry no writing: your game or app draws names and markers itself, at the positions in `layout.json`.

### Sprites

A sprite set made from the Grimli picture above: first a view heading south-east, then the move action in that direction, 8 frames. This set was the sprite tools' first test run, approved during testing rather than by the owner.

| View, SE | Move, SE |
|---|---|
| ![Grimli drawn heading south-east](docs/examples/sprite-view-se.webp) | ![Grimli walking south-east, animated](docs/examples/sprite-walk-se.gif) |

The frames as they appear in the downloaded sheet, one row per direction:

![8 walk frames side by side](docs/examples/sprite-walk-se-strip.webp)

Two more actions from the trial runs before the sprite tools were built. They used the same models and steps, by hand:

| Close attack | Run, SE |
|---|---|
| ![Grimli swinging his hammer](docs/examples/trial-attack.gif) | ![Grimli running south-east](docs/examples/trial-run-se.gif) |

### 3D models

Grimli as a 3D model, made with `generate_model` from the Grimli picture above, detail game: 30,000 triangles, 2048 px textures, 12 MB. These are the model's own four sides (`views.webp`), not a drawing. Approved by the owner.

![Grimli in 3D from the front, left, back and right](docs/examples/grimli-3d-views.webp)

### Sound effects

Approved by the owner. GitHub can't play sound inside the page: click a name to open the file.

| Sound | Prompt | Length |
|---|---|---|
| [coin](docs/examples/sound-coin.m4a) | A few thick gold coins dropped on a wooden bench | 0.6 s |
| [barrier](docs/examples/sound-barrier.m4a) | Deep soft magical hum rising quickly into a solid shield closing, dull resonant thud | 0.6 s |
| [frost-bomb](docs/examples/sound-frost-bomb.m4a) | Glass flask shattering, then ice crackling and spreading quickly across metal | 2.6 s |
| [repair-perfect](docs/examples/sound-repair-perfect.m4a) | Bright clear bell-like ring on tuned steel, part locking perfectly into place, ring fading out | 2 s |
| [lantern-travel](docs/examples/sound-lantern-travel.m4a) | Small metal lantern swinging and squeaking softly over light footsteps walking on a dirt road | 1.6 s |
| [warn-charge-up](docs/examples/sound-warn-charge-up.m4a) | Electric hum from a copper coil that starts quiet and low and steadily rises in pitch and loudness, continuous | 2 s |
| [victory](docs/examples/sound-victory.m4a) | Short warm fanfare on low brass and hammered dulcimer, three rising notes, ends cleanly | 2.6 s |
| [defeat](docs/examples/sound-defeat.m4a) | Slow falling low strings with a clockwork mechanism winding down to silence | 2.2 s |

No music track and no lore entry has been approved yet, so there are no examples of those.

## Connect Claude Code

The service is an MCP server over HTTP at `http://FORGE_HOST:8765/mcp`, for example `http://192.168.0.217:8765/mcp`. Every request needs the token from `FORGE_TOKEN=` in `.env` on the asset computer.

1. On the asset computer, let the other computer through the firewall: in the web page's Admin tab, Firewall section, once `make firewall-install` is done. Without the helper, use `make firewall-allow IP=192.168.0.247`. If it can't connect, the error or the [troubleshooting table](docs/mcp-connect.md) points to the Admin tab.
2. On the asset computer, run `make mcp-command`. It prints the command below with the token filled in.
3. Run it on the other computer:
   ```bash
   claude mcp add --transport http forge-assets http://192.168.0.217:8765/mcp \
     --header "Authorization: Bearer <FORGE_TOKEN>"
   ```
4. In Claude Code, run `/mcp`: `forge-assets` should show as connected. Then ask *"Call service_status on forge-assets."*

To share the setup through your project's repository instead, put a `.mcp.json` in its root that reads the token from an environment variable, so the token never goes into git:

```json
{
  "mcpServers": {
    "forge-assets": {
      "type": "http",
      "url": "http://192.168.0.217:8765/mcp",
      "headers": { "Authorization": "Bearer ${FORGE_TOKEN}" }
    }
  }
}
```

The full guide, with adding more computers, the SSH tunnel and what to do when it fails: [docs/mcp-connect.md](docs/mcp-connect.md).

The web page at `http://FORGE_HOST:8765/ui/` does the same things with the same token. `make forge-url` prints both addresses.

## What the MCP server offers

Generating can take minutes, so the generate tools answer at once with a job id. Claude then checks with `job_get`, which says how long to wait before asking again.

The `generate_*` tools, `expand_prompt` and `lore_imagine` take an optional `concept`, to work in another style than the one in use ([how to ask for one](#ask-for-a-specific-concept)). For sound and music it matters only when a text model writes the prompt.

| Group | Tool | What it does |
|---|---|---|
| Generate | `generate_image` | Characters, creatures, props, vehicles, icons, backgrounds, story panels and portraits. Up to 8 versions per job, up to 4 reference pictures, optional transparent background. |
| | `generate_map` | A map without writing, from a layout of areas, paths and places. |
| | `generate_sound` | A sound effect, 0.2–30 s, optionally a seamless loop. |
| | `generate_music` | An instrumental track, 10–240 s, with key and tempo, optionally a loop cut to whole bars. |
| | `generate_speech` | An English voice reading your text aloud, in a voice you describe or in the voice of an earlier version. |
| | `audio_mix` | Speech together with music and sounds from the library. The music goes down while the voice speaks. The settings can be used again for the next speech, and `paragraphs` splits a long reading into short mixes. |
| | `show_create` | A story show: a video where library pictures change with the text of a mix or speech, with subtitles. |
| | `generate_model` | A textured 3D model (GLB) from a prompt or from a library picture, for the game or for a 3D printer. |
| | `model_print` | Any 3D model as an STL for a 3D printer, at a height in millimetres, with a check for holes and loose pieces. |
| | `asset_mirror` | The next version of an image as a left-right flip, in about a second. |
| Prompts | `expand_prompt` | Turns a short idea into 1–3 detailed prompts to pick from. Nothing is queued. |
| | `text_generate` | Follows your own instruction and answers as JSON in the shape you give: sorting, pulling out facts, texts in a set form. |
| Concepts | `concept_list`, `concept_get` | The concepts with their groups, which one is in use, and their texts. |
| | `concept_create`, `concept_update` | Add a concept, or change one of your own. Presets, deleting and choosing the one in use stay in the Settings tab. |
| Lore | `lore_list`, `lore_get`, `lore_write` | Read and store your project's world: places, characters, factions, stories. |
| | `lore_imagine` | The big text model writes a new lore entry that fits the rest. |
| Sprites | `sprite_create` | Starts a set from a library picture or an uploaded one: a character, or a vehicle. |
| | `sprite_views` | Draws the character or vehicle heading in the chosen directions. |
| | `sprite_animate` | Animates a character's action in one or more directions, 4–8 frames each. |
| | `sprite_reframe` | Picks other frames from the same clip, without generating again. |
| | `sprite_list`, `sprite_get` | The sets, their views and animations, and links to the sheets. |
| | `sprite_review` | Records the owner's approval or rejection of a view or animation. |
| Library | `asset_list`, `asset_get` | Every asset and version, with its prompt, seed, models, a preview and download links. |
| | `asset_check` | What the automatic check found on a version, and why. |
| | `asset_review` | Records the owner's approval or rejection of a version. |
| Queue | `job_get`, `job_list`, `job_cancel` | A job's progress and place in line, recent jobs, and cancelling. |
| | `queue_givers`, `queue_pause`, `queue_resume`, `queue_giver_set` | Who gives the service work, and putting one project's or person's jobs on hold and back. See [Pausing one project](docs/mcp-connect.md#pausing-one-project). |
| | `service_status` | The concept in use and the others, ComfyUI, the graphics card, free memory and disk, model files present, and the queue. |

**For programs that use the service:**
- **`clientRef`** on `generate_*`, `sprite_views` and `sprite_animate` is your own id for a request. Send the same request with the same id again, for example after a restart, and you get the job it already made, even one that failed or was cancelled. Use a new id to try again. The same id with a different request is refused. Ids belong to the token's holder, or to the computer's address when the main token is used. `job_list` finds jobs by `clientRef`.
- **`prefix`, `limit` and `offset`** on `asset_list`, `sprite_list` and `job_list` send part of a long list, as `{ total, offset, limit, … }`. Without them the answer is a plain list, as before. On `job_list`, `limit` alone also keeps the plain list.

Claude records a review only when you've said what you decide; it never approves or rejects on its own, and never approves audio, which it can't hear. The one exception is for sprites: a project's own admin page may pass on your click on Approve, for exactly the version you clicked, never automatically or in bulk. Download links and previews need the same token as MCP. Reference pictures are uploaded with `PUT /references/{name}`.

What to ask Claude, for example (many more, for every part of the service, in [docs/prompt-examples.md](docs/prompt-examples.md)):
- *"Generate a creature named rivet-beetle: a dog-sized beetle of riveted brass plates, facing left, transparent background. Show me the preview."*
- *"Give me three long prompts for a rusty steam truck, then make two versions of the one I pick."*
- *"Generate a prop named tea-stall: a small street tea stall, with the japanese-woodblock concept."*
- *"Generate a creature named moss-fox, 768 × 1024, with the card-creature concept."*
- *"Create a concept named Lighthouse Keeper: a calm puzzle game on a cold coast, gouache, muted blues."*
- *"Make a 60 s calm garage loop at 90 bpm."*
- *"Make a 3D model named grimli-3d from grimli@v001."*
- *"Make a sprite set from grimli@v001, walking south-east."* Claude draws the view first and waits for your approval before animating it.

## What the web page offers

Open `http://FORGE_HOST:8765/ui/` and sign in with a token. **Sign out** is at the top right. When the service has been updated, a bar asks you to **Reload** the page.

| Tab | What you can do |
|---|---|
| **Generate** | Make an image (name, kind, prompt, leave out, references, width, height, 1–8 versions, seed, transparent background). Make a map from a JSON layout of areas, places and paths. Both forms show the concept they will use, with a preview: click it to pick another for that form only, or untick **Add the concept's style**. Upload a reference picture to use in References. Under every prompt, but not under speech: **Expand** writes 1–3 long prompts, and **Use this** puts one in the box; **Imagine a new prompt for each version** and **Use lore** change how the job writes prompts. |
| **Audio** | Four forms, one button each. **Voice:** read an English text aloud, in a new voice you describe or in the voice of an earlier version (**Whose voice**, or **Use this voice** in a speech version). **Sound effect:** 0.2–30 s, optional seamless loop. **Music:** 10–240 s, BPM, key, 1–4 versions, optional loop. **Mixer:** a speech with music and sounds: choose each sound's level and the paragraph it plays at, and **Use this mix again** for the next one. |
| **Shows** | Make a story show from a mix or a voice and library pictures: choose each picture, the paragraph it appears at and how the camera moves, or **Add one for every paragraph**. Watch the finished shows with subtitles, and **Change this show** to make the next version. |
| **Queue** | A live timeline of the last 15 minutes to 7 days: one row per computer and a Card row, with estimated start and finish for waiting jobs. Below it, **Task givers**: **Pause** one project's jobs and **Resume** them later. Then the jobs running, waiting and on hold now. |
| **Actions** | Everything that made or changed something, with where it came from (MCP, web page, script, direct to ComfyUI). Search, filter by source, choose the time span, page through. |
| **History** | Every job with its state, progress, place in line and results. Search, filter by state, **Cancel** a waiting or running job, open a result, or jump to its sprite set or lore entry. |
| **Library** | Every asset as a card with its review status and check verdict. Search, filter by type, status and check. Open a version to see its prompt, seed, size, sound details, models and check result, then: download any of its files, **Approve** or **Reject** with a note, and for images **Mirror** or **Make 3D**. |
| **3D** | Make a 3D model from a prompt or a picture (choose from the library or upload one), with kind, model (TRELLIS.2 or Pixal3D), detail, concept (from a prompt), triangles, 1–4 versions and seed. Below, the 3D models, searchable. Open one to turn it in the viewer: **Play** to spin, **Colour**, **Shape only**, **Triangles**, **Four sides**, **Source picture**, **Reset view**. **Download STL** at a height in millimetres, with the printing check. |
| **Sprites** | **New sprite set** from a library picture or an uploaded one, with a description and a height in pixels. In a set: a grid of actions × directions; click a picture to review it, or an empty cell to fill it. **Make** views or an action in chosen directions, 4–8 frames, 1–3 versions each, with a correction note. In a version: **Approve**, **Reject**, **Make version with these** frames, **Redo with a correction**. Per action: download the **Sheet** (PNG) and its **JSON**. |
| **Lore** | List, read, write and **Delete** entries (name, title, kind, text). **Imagine a new entry**: the big text model writes one that fits the rest, as a queued job. |
| **Usage** | Card time for the last day, week, month or everything: by model, by computer, and a chart per day, or per hour of one day. |
| **Settings** | **Concept:** pick the style and world for everyone by its preview picture, with a search box and groups to find it, edit the texts, save your own, **Draw a preview** of it, or let a text model write one ([guide](docs/concepts.md)). It needs no admin password, only the normal token. |
| **Admin** | Only on the asset computer, with the admin password. **Create token** for a person (MCP and web page, or web page only), then **Copy** it, **Regenerate** or **Revoke** it later. **Let in a computer** by IP address or name, to one of three lists, and **Remove** it. **Firewall:** turn it on or off, and choose who may reach the service, the fake camera, SSH and vision-service, then **Save**. Without the firewall helper, each list change shows the `make firewall-…` command to run instead. Edit the automatic check's limits and texts, **Save**, or **Set default**. |

### Only on one side

- **Only in the web page:** uploading pictures (MCP takes them through `PUT /references/{name}`), the Queue timeline, the Actions log, Usage, Admin, the 3D viewer, searching, making a 3D model straight from a library image's window, and choosing the concept in use, changing presets or deleting concepts.
- **Only through MCP:** the full `service_status` report with every model file. The web page shows a short version in its top line: ComfyUI, free card memory and the job running. Everything else in the MCP table has a button in the web page.

## What it makes

| Tool | Makes | Files in each version |
|---|---|---|
| `generate_image` | creatures, characters, props, vehicles, icons, backgrounds, story panels, portraits | `original.png`, `final.webp`, optional `transparent.png` |
| `generate_map` | world, region and hunt-path maps from a layout | `final.webp`, `overlay.png`, `guide.png`, `layout.json` |
| `generate_sound` | sound effects, 0.2–30 s, optional loop | `final.webm` (Opus), `final.m4a` (AAC), `original.flac`, `waveform.png` |
| `generate_music` | instrumental music, 10–240 s, optional loop | the same, plus `loop-test.webm` for loops |
| `generate_speech` | an English text read aloud, up to 5,000 characters | the same as sound, plus `voice-sample.wav`, which the voice is copied from |
| `audio_mix` | a story: speech with music and sounds around it | `final.webm` (Opus stereo), `final.m4a` (AAC), `original.flac`, `waveform.png` |
| `show_create` | a story show: pictures that change with the story | `final.mp4` (H.264, AAC, subtitles), `captions.vtt`, `poster.webp` |
| `generate_model` | 3D models of props, vehicles, buildings, characters and creatures | `model.glb`, `views.webp` (four sides), `picture.png` it was made from |
| `sprite_*` | character animations and vehicle views | one PNG sheet per action with its JSON; a PNG per view |

Time per version on the RTX 3060, measured 2026-12-23. Only one model family fits on the card at a time. So the first job after a different type waits for its models to load.

| Type | Same type as the job before | After a different type |
|---|---|---|
| Image, with transparent cutout | 12 s | 76 s |
| Map, 1 place | 26 s | 47–96 s |
| Map, 6 places | 55 s | not measured |
| Sound effect | 1–2 s | 13–21 s |
| Music, 60–90 s | 21–36 s | 55–75 s |
| Music, 240 s | 78 s | not measured |
| 3D model from a picture, detail game (measured 2026-12-25) | 1.5 min for a slim figure, 5 min for a bulky object | not measured separately |
| 3D model from a prompt, detail game, bulky object | not measured | 6 min |
| 3D model from a prompt, detail print, bulky object | not measured | 11 min |

A story show is drawn by the processor, so it doesn't wait behind jobs for the card. A show of 2 min 24 s took 1 min 35 s (measured 2026-12-28).

A job with transparent backgrounds makes all its versions first, then removes the backgrounds. The removal model pushes the image model off the card, so that swap now happens once per job instead of once per version. For example, 4 transparent versions took 37 s in all. The next image job then waits about 60 s for the image model to load again.

`asset_mirror` makes the next version of an image as a left-right flip, for example to turn a figure that faces right into one that faces left. It takes about a second and doesn't use the graphics card. The web page has a Mirror button for the same thing.

### Automatic check

Every new picture, map, sound, music, speech and mix version is measured right after it is made, and older versions are measured when the service starts. The result is one of three verdicts with an explanation in plain words, also when nothing is wrong: **no problems**, **worth a look**, or **clearly wrong**. It shows on the library cards, in the detail window, and in `job_get`, `asset_get` and `asset_check`.

- **Pictures and maps:** the size, and whether it is blank. For a transparent character, creature, prop, vehicle or icon also: cut off at an edge, background left inside or beside it, drawing erased by mistake, loose bits, a pale rim.
- **Sound and music:** length, silence at the start, end or middle, distortion, loudness, an abrupt end, and the join of a loop.
- **Speech and mixes:** silence at the start or end, distortion, loudness, and an abrupt end. It does not check whether every word was said, so listen to it.

It is measuring, not an AI's opinion. It can't tell whether a picture matches the prompt, has six fingers, or whether a sound is pleasant. It never approves, rejects or remakes anything, and "worth a look" can be a false alarm. 3D models, sprites and story shows are not checked.

The limits and the explanations are one JSON you can edit in the web page's Admin tab, with a button to set the defaults back (see [docs/mcp-connect.md](docs/mcp-connect.md#check-rules)).

### 3D models

A picture becomes a 3D model you can turn around or let spin with **Play**, with colours, metal, roughness and fine surface detail in its textures. The **3D** tab and `generate_model` do the same things.

- **From a prompt:** FLUX.2 draws the object on a plain background, then a 3D model is built from that picture. **From a picture:** any library image or uploaded one with a single whole subject. To keep a look you like, get the picture approved first, then use it.
- **Two models** to choose from: TRELLIS.2 (the default) turns the subject to face straight ahead. Pixal3D keeps closer to the picture's colours, but the model stays turned the way the picture shows it. Try the other one when a result isn't good enough. `make models-3d` downloads both (16 GB).
- **Detail:**

| Detail | Triangles, at most | Textures | For |
|---|---|---|---|
| low | 8,000 | 1024 px | small or distant things |
| game (default) | 30,000 | 2048 px | normal use in a game |
| high | 150,000 | 4096 px | close-ups |
| print | 200,000 | 2048 px | a 3D printer; a prompt is drawn with thick parts and a flat base |

- The file is a GLB: one mesh, Y up, about 1 unit in size. Three.js, Babylon.js, Godot, Unity, Unreal and Blender open it.
- **Bulky shapes need more time and card memory** than slim ones. If detail high or print doesn't fit on the card, the job builds the shape again less finely instead of failing.
- **Limits:** sides the picture doesn't show are guessed, and colours there can be wrong. The model has no skeleton and no animation. Thin or see-through things, such as wires, smoke and glass, come out badly.

**3D printing.** Open any 3D model and press **Download STL** with the height you want, or ask Claude (`model_print`). The STL is in millimetres, upright, standing on the plate. The page says how big it is, whether it has holes, whether it is in one piece, and whether there are hollow spaces inside. STL has no colour. Overhangs such as arms still need supports: turn them on in your slicer.

### Sprites

A sprite set turns one character picture into animations. It is a grid of actions × directions that you fill as you need it: one action in one direction is already a valid set, and more can be added or redone at any time. The **Sprites** tab and the `sprite_*` tools do the same things.

1. **Create** a set from a library image or an uploaded one: `sprite_create`.
2. **Views:** draw the character heading in the directions you want, then the owner approves them: `sprite_views`, `sprite_review`. Directions are where the character is heading on screen, so W walks and looks left.
3. **Animate** an action in those directions, 4–8 frames each: `sprite_animate`. A try that isn't good enough can be redone with a correction, or given other frames of the same clip without generating again (`sprite_reframe`).
4. **Download** one sheet per action: a PNG with a row per approved direction, and a JSON file in Aseprite's format, which Phaser and other engines read. `sprite_get` has the links.

**Vehicles** get still views only: create the set with `subject: vehicle`, and with `facing`, which way the front points in the picture. They are turned straight from their own picture, with no front view in between, and come out on a see-through 1024×1024 square with no ground or shadow. The middle of the area the wheels stand on is always at the same point, 512 across and 768 down, estimated from the outline, so an overhanging bumper can shift it a little. The four diagonal views (NE, SE, SW, NW) share one scale; the straight ones (N, E, S, W) are close, but not measured. `cameraTilt` sets how high the camera stands: `high-angle` (the default), `elevated` or `eye-level`. These are the turning model's own words; it can't be given exact degrees. The model sometimes leaves a vehicle pointing the way it did. When a view should be the mirror direction of the picture, the service notices this, draws it again up to twice, and marks it `notTurned` if that didn't help. Parts the picture doesn't show, such as the back, are filled in by the model, so compare the views with each other before approving.

The 19 actions:

| Kind | Actions |
|---|---|
| Loops | move, run, idle, ladder up, ladder down |
| Play once and return to the stance | close attack, distant attack, spell casting, buff casting, roll, jump, double jump, use, damage, and "do something", which you describe yourself |
| End in a pose and stay there | crouch, open, death |

- **Do something** can have a name (`label`), so one set can hold several: `hammer` gets its own row and its own sheet, `do-something.hammer`. It can also loop (`loop`) or stay in its last pose (`stays`).
- **Close** and **ladder down** are open and ladder up played backwards. They take seconds, and need the approved original in the same direction.
- **Ladder up** starts from a climbing pose, which is drawn first. That adds about 3 minutes. It looks best from behind (N).
- Projectiles, magic effects, doors and ladders are left out of the pictures, so the game can draw its own.

| Step | Time | Models, downloaded separately |
|---|---|---|
| One view | about 40 s, plus about 2 min to load | `make models-turn` (31.3 GB) |
| One animation in one direction | about 3.5 min, plus about 2 min to load | `make models-animate` (38 GB) |

These models take most of the computer's memory. While a sprite job runs, long prompts are refused, and other jobs wait in the queue.

### Long prompts, concepts and lore

Two text models run on the processor, because ComfyUI has the graphics card. A llama.cpp server holds them and loads one at a time.

| Model | Used for | Speed on this computer, measured 2026-12-24 |
|---|---|---|
| Qwen3-VL 8B (5 GB) | long prompts; quick concept drafts | about 30 s per prompt; about 4 s per 20 words |
| Qwen3.6 35B-A3B (17.7 GB) | lore; concept drafts | about 2 min to load, then about 7 tokens a second |

What they do:
- **`expand_prompt`**, and the **Expand** button on each Generate form, turn a short idea into 1–3 detailed prompts, each different. You read them, pick one and edit it before generating. Nothing is queued.
- **`text_generate`** gives the same models your own instruction and a JSON schema, and answers in that shape. The schema fixes the shape, not whether the answer is right. No concept or lore is added, and nothing is queued or saved.
- **`imagine: true`** on any `generate_*` tool, or the **Imagine a new prompt for each version** box, lets the job write a different detailed prompt for every version. Each version's record keeps the prompt it used and the short idea, as `shortPrompt`. It adds about 40 s per version.
- **`useLore: true`** lets the stored lore shape those prompts.
- **Write a draft** in the Settings tab turns a sentence about your project into a concept. You choose the big or the small model, and nothing is saved until you save it.
- **Lore** is your project's world: places, characters, factions, stories. `lore_list`, `lore_get` and `lore_write` read and store entries; the web page's **Lore** tab does the same. A replaced or deleted text is kept in `data/forge/lore/history/`.
- **`lore_imagine`**, and **Imagine a new entry** in the Lore tab, let the big model write a new entry that fits all the lore so far. It is a queued job of a few minutes, so it never competes with generation for memory.

The first request after a while waits for its model to load: up to about 2 minutes for the big model, and the switch between the two models costs the same. A model unloads after 10 idle minutes to give the memory back.

Every version keeps:
- its prompt, seed and models, with file hashes;
- the exact ComfyUI workflow it ran.

The same request with the same seed gives the same result. A new version never replaces an old one.

## Start here

| Step | Guide |
|---|---|
| 1. Set up ComfyUI and download the models | [docs/comfyui-setup.md](docs/comfyui-setup.md) |
| 2. Create the settings file and start the service | `cp .env.example .env`, then `make token`, fill in the rest as [.env.example](.env.example) explains, then `make forge-up` |
| 3. Connect your other computers | [docs/mcp-connect.md](docs/mcp-connect.md) |
| 4. Choose a style for your project | [docs/concepts.md](docs/concepts.md) |
| 5. Back up | [docs/backup.md](docs/backup.md) |

## Everyday commands

Run `make` on its own to list every command.

| Do | Command |
|---|---|
| Start everything | `make forge-up` |
| See if it's running and healthy | `make comfy-ps` |
| Check ComfyUI is local-only and sees the card | `make comfy-check` |
| Web page and MCP addresses | `make forge-url` |
| Service log, with each request's address and status | `make forge-logs` |
| Rebuild and restart the service, after changing its code or `.env` | `make forge-restart` |
| Free all video memory | `make comfy-restart` |
| Rebuild after a code change | `make forge-build forge-up` |
| Which text model is loaded | `make llm-status` |
| Text-model server log | `make llm-logs` |
| Start a fake camera for testing video input: `rtsp://FORGE_HOST:8554/test`, or HLS at `http://FORGE_HOST:8888/test/index.m3u8`. This computer and the IP addresses in `MCP_RECEIVERS` and `WEB_RECEIVERS` may watch | `make cam-up` (`CAM_SIZE=640x480 CAM_FPS=15`, or `CAM_READERS=192.168.0.50` for other viewers) |
| Stop the fake camera | `make cam-down` |
| Let the Admin tab's Firewall section change the firewall (once; asks for your password) | `make firewall-install` |
| What the firewall helper did last | `make firewall-log` |
| Back up your own concepts, or put them back | `make concepts-backup`, `make concepts-restore` |
| Run the automatic tests (no graphics card needed) | `make svc-test` |
| Type-check | `make svc-typecheck` |

**Start at boot.** Docker starts with the computer, and all four containers (ComfyUI, Postgres, the text-model server, the service) use `restart: unless-stopped`. So they come back after a reboot or a crash. A container you stopped yourself with `make forge-stop` or `make comfy-stop` stays stopped until you start it again.

## The job queue

Several computers can use the service at once. They share one graphics card through one queue:
- **No waiting on an open connection.** The generate tools answer at once with a job id. Claude or the web page then checks with `job_get` until the job is done.
- **One job at a time.** Only one job uses the card, so jobs can't run out of memory by competing. Lore jobs wait in the same line: they use the processor, but the big model needs most of the free memory.
- **Fair between computers.** A computer's first waiting job goes ahead of another computer's second and third. Within the same turn, older jobs go first.
- **Place in line and a rough wait.** `job_get` and the History tab show each waiting job's position, the jobs ahead, and estimates in seconds. The estimates include loading models when the kind of job changes, about 15–60 s. `job_get` also says how long to wait before checking again.
- **Survives restarts.** A job that was running when the service or computer restarted continues where it stopped: at the unfinished version, or for maps, at the place being painted. Finished versions aren't made again.
- **Time limit:** `JOB_TIMEOUT_MINUTES` in `.env`, 15 by default. It counts only while a job runs, not while it waits.

The web page's **Queue** tab draws the queue as a live timeline:
- one row per computer, plus a Card row showing what the graphics card was doing;
- grey for waiting, color for running, dashed outlines for the estimated start and finish of jobs still to come;
- below it, a table of what is running and waiting now.

The **Usage** tab sums up the card's work for the last day, week, month or everything logged:
- **Per model:** runs, card time, the average run, how often the model had to load and the time that cost, and what it made: images, 3D models, seconds of audio, audio codes, and for the text models the tokens they read and wrote. Text-model time is processor time and isn't counted in card time.
- **Per computer:** jobs, results, card time and the time spent waiting.
- **Per day:** card time, as a chart by model.

Audio codes are the tokens ACE-Step's planner writes, 5 per second of music. The image and sound models write no tokens. Every ComfyUI and text-model run is logged to `data/forge/usage.jsonl`. Model runs before this log existed aren't counted.

The queue is [DBOS Transact](https://github.com/dbos-inc/dbos-transact-ts), an MIT library inside the service. It keeps its state in the Postgres container.

## Where things are

| Path | What | In git |
|---|---|---|
| [service/](service/) | The service: TypeScript, Node 24 | yes |
| [workflows/](workflows/) | ComfyUI workflows the service fills in | yes |
| [config/](config/) | The concept presets, the model list with licences, and [config/llm-models.ini](config/llm-models.ini) for the text models | yes |
| [docker/](docker/), [docker-compose.yml](docker-compose.yml) | Container definitions | yes |
| [.env.example](.env.example) | Every setting explained, to copy to `.env` | yes |
| `.env` | Token, addresses, Hugging Face token | **no**, secret |
| `data/forge/library/` | Every asset version: `{type}/{name}/v001/…` | no |
| `data/forge/jobs/` | Every job's state, progress and versions, one file per job | no |
| `data/postgres/` | The database: your concepts and the one in use, and the job queue's order, checkpoints and time limits | no |
| `data/forge/work/` | In-between files of running jobs; emptied when a job ends | no |
| `data/forge/usage.jsonl` | One line per ComfyUI run, for the Usage tab | no |
| `data/forge/check-rules.json` | Your own limits and texts for the automatic check, saved in the Admin tab | no |
| `data/forge/access.json` | Addresses and names added in the Admin tab | no |
| `data/forge/firewall.json`, `firewall-status.json` | The Firewall section's choices, and what the root helper last did with them | no |
| `data/forge/lore/` | Lore entries, one JSON file each; older texts in `history/` | no |
| `data/comfyui/models/` | Models, about 26 GB, plus 69 GB for sprites and 16 GB for 3D; downloadable again | no |
| `data/llm/models/` | The two text models, 22.7 GB | no |

**Style.** Unless a request turns it off, the texts of its concept are added to picture, map and 3D model prompts: the one it names, or else the one in use. Presets are in [config/concepts.json](config/concepts.json); your own and the choice are in the database. See [docs/concepts.md](docs/concepts.md).

## Safety

- ComfyUI listens on `127.0.0.1:8188` only. Never open port 8188.
- Postgres listens on `127.0.0.1:5432` only, with a random password from `.env`.
- The text-model server listens on `127.0.0.1:8090` only, and the speech server on `127.0.0.1:8092` only. They have no login, so never open those ports.
- The service listens on `FORGE_HOST:8765`, a home-network address.
- The fake camera, when started with `make cam-up`, listens on ports 8554 (RTSP) and 8888 (HLS) on every network address. It has no token: it lets only the listed IP addresses watch, and only this computer publish. With the firewall on, open it in the Admin tab's Firewall section.
- Every request needs a token: the main one from `.env`, or a person's own token made in the Admin tab, which can be limited to the web page, regenerated or revoked. Only fingerprints of those are stored. The service won't start without a main token of at least 32 bytes.
- Requests are refused when they come from an address the service doesn't allow, or carry a foreign `Host` or `Origin`. Allowed addresses come from `MCP_RECEIVERS` and `WEB_RECEIVERS` in `.env`, plus those added in the web page's Admin tab. "Web page only" addresses get the web page but not MCP.
- Anyone with a token can use the Settings tab, so they can switch, change or delete concepts for everyone.
- The Admin tab works only on the asset computer itself, and needs `ADMIN_TOKEN` from `.env` on top of the normal token.
- The firewall (ufw) is changed by a small root helper, installed once with `make firewall-install`. The service only saves the Firewall section's choices to a file; the helper, a root-owned copy in `/usr/local/lib/forge-firewall/`, applies them. It opens only the service, fake camera, SSH and vision-service ports, only to home-network addresses, and leaves other ufw rules alone. `make firewall-uninstall` removes it.
- Names are checked, and every file path must stay inside the library.
- Tokens are never logged.

Traffic on the home network isn't encrypted. If you don't trust the network, use an SSH tunnel; see [docs/mcp-connect.md](docs/mcp-connect.md).

## Licences

This project's own code is under the MIT licence; see [LICENSE](LICENSE). The models it downloads keep their own licences:

| Model | Used for | Licence |
|---|---|---|
| FLUX.2 klein 4B fp8, Qwen3 4B encoder, FLUX.2 VAE | images, maps | Apache 2.0 |
| BiRefNet | transparent backgrounds | MIT |
| TRELLIS.2 4B (Microsoft), Pixal3D (Tencent ARC), MoGe-2 | 3D models | MIT |
| DINOv3 (Meta), inside both 3D models | reads the picture | DINOv3 License |
| ACE-Step 1.5 turbo | music | MIT |
| Qwen3-TTS 1.7B, VoiceDesign and Base | speech | Apache 2.0 |
| Stable Audio 3 small-sfx, T5Gemma encoder | sound effects | Stability AI Community Licence, Gemma terms |
| Qwen3-VL 8B Instruct, Q4_K_M by Unsloth | long prompts | Apache 2.0 |
| Qwen3.6 35B-A3B, UD-IQ4_XS by Unsloth | lore | Apache 2.0 |
| llama.cpp server | runs the text models | MIT |

The DINOv3 licence allows selling what you make with it. It forbids military and weapons use, and asks you to pass the licence on if you give the model file itself to others.

Sound effects carry obligations when the game ships:
- show "Powered by Stability AI";
- include a notice file;
- register at stability.ai while yearly revenue is under USD 1M.

Details: [docs/comfyui-setup.md](docs/comfyui-setup.md).

## Results and history

- [docs/stage1-results.md](docs/stage1-results.md): first files by hand, memory and time.
- [docs/stage3-results.md](docs/stage3-results.md): sound and music.
- [docs/stage4-results.md](docs/stage4-results.md): maps.
- [docs/stage5-results.md](docs/stage5-results.md): final checks.
- [.ai/specs/2026-12-23-asset-service-prompt.md](.ai/specs/2026-12-23-asset-service-prompt.md): the original specification.
