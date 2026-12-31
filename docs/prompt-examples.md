# What to ask Claude: prompt examples

Things you can type in Claude Code on any connected computer once `forge-assets` is connected ([how to connect](mcp-connect.md)). Copy one and change the names and details.

- [Before you start](#before-you-start)
- [Images](#images)
- [Reference pictures](#reference-pictures)
- [Maps](#maps)
- [Sound effects](#sound-effects)
- [Music](#music)
- [Speech](#speech)
- [Speech with music and sounds](#speech-with-music-and-sounds)
- [Story shows](#story-shows)
- [Long prompts](#long-prompts)
- [Lore](#lore)
- [3D models](#3d-models)
- [Sprites](#sprites)
- [Reviewing](#reviewing)
- [Finding and downloading](#finding-and-downloading)
- [Queue and status](#queue-and-status)
- [A whole character, start to finish](#a-whole-character-start-to-finish)

## Before you start

- **Say "with forge-assets"** the first time in a conversation, so Claude uses this service.
- **Names** are lower-case with dashes: `rivet-beetle`. Asking again with the same name adds a version (`v002`, `v003`…). Nothing is replaced.
- **Point at one version** as `rivet-beetle@v002`.
- **You decide what is approved.** Say so in plain words. Claude can't hear sound, so listen to it yourself on the [web page](mcp-connect.md#4-the-web-page).
- **Generating takes time.** Claude gets a job number at once and checks on it. Add "show me when it's done" if you want it to wait.

## Images

Tool: `generate_image`. Kinds: character, creature, prop, vehicle, icon, background, story-panel, portrait. The style of the [concept](concepts.md) in use is added unless you turn it off, or name another concept: *"…with the forge-assets concept anime"*. How to name one for a request or a whole project: [Ask for a specific concept](concepts.md#ask-for-a-specific-concept).

> List the forge-assets concepts for card games.

> Generate a creature named moss-fox: a small fox with moss on its back, 768 × 1024, with the forge-assets concept card-creature. Leave the panel empty.

> With forge-assets, generate a creature named rivet-beetle: a dog-sized beetle built from riveted brass plates, facing left, transparent background. Show me the preview when it's done.

> Make 4 versions of a prop named rune-wrench: a heavy steel wrench with glowing blue runes, on a plain background. Show me all four.

> Generate a background named garage-night, 1536×864: a dark garage interior lit by one forge, no people.

> Make an icon named oil-can, 512×512, with a transparent background. Leave out any text and any hands.

> Make rune-wrench again with the same seed as v002, but with red runes.

> Mirror grimli@v001 so he faces the other way.

Width and height go from 256 to 2048, in steps of 16. Ask for several versions in one request: it's faster than several requests.

Mirroring (`asset_mirror`) takes about a second. Things held in one hand move to the other hand.

## Reference pictures

A reference keeps a character or style the same in a new picture. Use up to 4, from the library or uploaded.

> Generate a portrait named portrait-grimli using grimli@v001 as the reference: head and shoulders, serious look.

> Upload ./sketches/teo.png to forge-assets as the reference teo-sketch, then use it to generate a character named teo.

Uploading and downloading use plain web requests, so Claude needs the token in the `FORGE_TOKEN` variable on the computer it runs on ([option C in the guide](mcp-connect.md#3-add-the-service-to-claude-code-other-computer)). PNG, WebP and JPEG work, up to 20 MB.

## Maps

Tool: `generate_map`. Kinds: world, region, hunt-path. You describe areas, places and paths; Claude turns them into positions.

> Generate a world map named iron-valley: an aged parchment map of a dark fantasy realm. Mountains across the north, a lake in the middle, a swamp in the south-east. Put a mine in the mountains, a village on the west shore of the lake and a ruined tower in the swamp. A road joins the village and the mine.

> Make a hunt-path map named beetle-trail with 5 stops from the bottom left to the top right, joined by one path. Show me the overlay so I can check the positions.

> Make iron-valley again with the same layout, but move the tower further east.

Maps carry no writing. The game draws names and markers itself, from the positions in `layout.json`.

## Sound effects

Tool: `generate_sound`. From 0.2 to 30 seconds, mono.

> Generate a sound named wrench-hit: a heavy steel wrench striking a hollow brass shell, 1 second, 4 versions.

> Make a seamless loop named forge-fire: a low forge fire with soft crackling, 8 seconds.

> Make a sound named engine-start: an old steam engine coughing twice, then catching, 4 seconds.

Describe what makes the sound, what it hits and how it feels. For loops, listen to `loop-test.webm`: it plays the loop three times, so you can hear the joins.

## Music

Tool: `generate_music`. From 10 to 240 seconds, always without singing.

> Generate music named garage-theme: calm dark folk with acoustic guitar, low strings and a slow anvil beat, 90 seconds, 80 bpm, D minor, as a loop.

> Make 2 versions of a track named beetle-fight: fast, heavy drums, distorted hurdy-gurdy, tense, 60 seconds, 140 bpm.

Give the tempo (40 to 200 bpm) when you want a loop, so it is cut to whole bars. Without one it uses 90 bpm.

## Speech

Tool: `generate_speech`. English only, up to 5,000 characters per job.

**Find a voice first**, with a short text:

> Make 3 versions of speech named narrator, in the voice of an old man, deep and hoarse, slow and grim, telling a story by the fire: "The forge has not gone cold in three hundred years."

Each version is a different voice that fits the description. Listen to them on the web page and pick one.

**Then keep that voice** for everything else:

> Read this chapter aloud as chapter-one, in the same voice as narrator@v002: *(paste your text)*

> Now chapter-two, same voice.

Describe the voice: age, man or woman, tone, pace, accent and mood. Punctuation sets the pauses, and an empty line makes a longer one. Write numbers and abbreviations the way they are said, such as "three hundred" and "Doctor". Listen for skipped or wrong words: the automatic check can't hear them.

Voices are made up from your words. A recording of a real person can't be used as a voice.

## Speech with music and sounds

Tool: `audio_mix`. It uses versions already in the library, so make the speech, music and sounds first. It takes seconds and doesn't wait in the queue.

> Mix chapter-one@v001 with the music night-garage@v010. Keep a forge fire and wind quietly under all of it, and play hammer-blow@v003 at paragraph 8. Name it chapter-one-mix.

> The car should come in 3 seconds earlier, and the music is too loud under the voice.

> Mix chapter-two@v001 with the same settings as chapter-one-mix@v002.

Levels compare with the voice: 0 dB is as loud, -20 dB is faint. The music goes down by itself while somebody speaks. Every change makes a new version, so you can compare.

## Story shows

Tool: `show_create`. A video where pictures change with the story, move slowly and melt into each other. Make the mix first, then the pictures.

> Draw the black touring car and the old keeper from chapter-one, 3 versions each. I'll pick one of each.

> Now draw a wide story panel for every paragraph of chapter-one, 1344×768, with the car and the keeper I picked as references.

> Make a show from chapter-one-mix@v001 with those pictures, one at each paragraph. Name it chapter-one-show.

> Show the picture of the scratched bonnet 12 seconds into paragraph 5, and zoom in slowly.

Keep each story at 30 seconds or less, about 60 words. A longer reading can be split without reading it again:

> Split chapter-one into shows of at most 30 seconds, a few paragraphs each, with the same music and sounds.

Drawing people and things once and using them as references keeps them alike from picture to picture. Pictures of about the show's shape fill the screen; others are shown whole over a blurred copy. A game can also show the pictures itself: `scenes` in the show's record says when each one starts, and `captions.vtt` holds the subtitles.

## Long prompts

Two ways to get richer pictures and sounds from a short idea.

**Read the prompts first** (`expand_prompt`, 1 to 3 prompts, nothing is queued):

> Write 3 long prompts for a creature: "rusty swamp golem". Don't generate anything yet, I'll pick one.

> Use the second one, but make the golem taller. Two versions, named swamp-golem.

**Let each version get its own** (`imagine`):

> Generate 4 versions of a creature named swamp-golem from the idea "rusty swamp golem", with imagine on.

> Same again, and let the lore shape it.

**Get an answer in a fixed form** (`text_generate`):

> With forge-assets, sort these ten creatures into humanoid, quadruped, blob or many-legged. Give me JSON.

Each prompt adds about 30 to 60 seconds. This isn't available while a sprite is being made, because both need the memory.

## Lore

Tools: `lore_list`, `lore_get`, `lore_write`, `lore_imagine`. Kinds: world, place, character, faction, creature, item, event, story, note.

> List the lore we have in forge-assets.

> Store this as lore, a place named brass-quarter, titled "The Brass Quarter": *(paste your text)*

> Read the lore entry brass-quarter and suggest three quests set there. Don't change the entry.

> Imagine a new lore entry: a character named rust-saint, "The Rust Saint", a patron saint of broken engines that mechanics pray to before a hard repair. Medium length.

> Change brass-quarter so the guild leader is called Marta. Keep the rest as it is.

Imagined entries are saved when they're done, in a few minutes, and are written to fit the lore you already have. A replaced text is kept in the entry's history. Deleting works only on the web page.

## 3D models

Tools: `generate_model`, `model_print`. Kinds: prop, vehicle, building, character, creature.

> Make a 3D model named rune-anvil: a squat iron anvil bolted to a tree stump, brass rune inlays on its sides. Show me the four sides.

> Turn grimli@v001 into a 3D model named grimli-3d.

> Make grimli-3d again with Pixal3D, so I can compare the two.

> Make a low-detail 3D barrel for the background, at most 3,000 triangles.

**For a 3D printer:**

> Make a 3D model named beetle-mini for my 3D printer: a brass beetle with a broad domed shell and thick stubby legs. Then give me the print file, 60 mm high.

> Give me grimli-3d@v001 as a print file, 100 mm high, and tell me if it has holes or loose parts.

Describe one solid thing: its shape, parts and materials. Leave out smoke, wires, glass and surroundings. When starting from a picture, the whole subject must be visible. Models have no skeleton and no animation.

## Sprites

Tools: `sprite_create`, `sprite_views`, `sprite_animate`, `sprite_reframe`, `sprite_review`, `sprite_get`, `sprite_list`.

A sprite set is one character's grid of actions and directions, or one vehicle seen from up to eight directions. You can start with one cell and add more whenever you like. Directions are where the character is heading on screen: W walks and looks left.

**Start a set.** You approve each view before it's animated:

> Make a sprite set named grimli from grimli@v001: a stocky bearded blacksmith holding a large hammer. Draw him heading east and show me the view.

> The east view is good, I approve it. Now animate him walking east in 8 frames.

**Add more later:**

> Add west, north and south views to the grimli sprites.

> I approve all three. Add walking in those directions, 6 frames each.

> Add a close attack heading south-east, and make 2 versions so I can pick.

**Fix one result.** The others stay as they are:

> The close attack is too weak. Redo it, and have him raise the hammer higher above his head.

> Keep the same clip for walk east, but pick only 6 frames.

> Go back to v001 of walk east, I approve that one.

**Turn a vehicle.** Vehicles get still views, not animations:

> Make a vehicle sprite set named road-bell-wagon from bell-wagon@v011: a blue wagon with a bell hanging in its open frame, facing lower left in the picture. Draw it heading south-east and north-east, 2 versions each.

> Redo the north-east view: the bell hangs inside the frame, under the roof.

**Actions with something special:**

> Animate grimli heading east with "do something": he hammers on an anvil at waist height.

> Animate grimli heading east with "do something" named hammer: he hammers on an anvil at waist height, as a loop.

> Make grimli open something heading east. *(After you approve it:)* Now make close from it.

> Draw a north view of grimli, then make ladder up from it. *(After you approve it:)* Now make ladder down.

| You want | Action name |
|---|---|
| Walking, running | `move`, `run` |
| Standing still | `idle` |
| Fighting | `close-attack`, `distant-attack`, `damage`, `death` |
| Magic | `spell`, `buff` |
| Moving around | `crouch`, `roll`, `jump`, `double-jump`, `ladder-up`, `ladder-down` |
| Handling things | `use`, `open`, `close` |
| Anything else, in your words | `do-something`, with a name if you want several |

**Put it in the game:**

> Download the sprite sheet and JSON for grimli's move action into public/sprites, and load it in Phaser with an animation for each direction.

The sheet holds approved animations only. A view takes about 40 seconds and an animation about 3.5 minutes, plus about 2 minutes when the model has to load.

## Reviewing

Tools: `asset_review`, and `sprite_review` for sprites. Claude records your decision only after you say it.

> I approve rivet-beetle@v002. Reject v001 with the note "legs are wrong".

> Show me every image that is still waiting for my review, one at a time.

> I listened to wrench-hit: v003 is approved, reject the rest.

## Finding and downloading

Tools: `asset_list`, `asset_get`, `asset_check`.

> Which new sounds did the automatic check flag, and why?

> List all approved creatures in forge-assets.

> Show me gargi@v010 with its prompt and seed.

> List only the assets whose names start with s2-, 50 at a time.

> Download the approved version of rivet-beetle as a transparent PNG into public/assets/creatures.

> Compare the approved assets in forge-assets with the files in public/assets, and tell me what's missing. Don't download anything yet.

Downloads need the `FORGE_TOKEN` variable, as for uploads above.

## Queue and status

> Add Space Game as a task giver; its asset names start with sg-. Then pause it.

> Resume Space Game.

Tools: `service_status`, `job_list`, `job_get`, `job_cancel`, `queue_givers`, `queue_pause`, `queue_resume`, `queue_giver_set`.

> Is forge-assets working? How much is waiting in the queue?

> When will my last job be done?

> Show me the jobs that failed and why.

> Cancel the beetle-fight job.

Cancelling keeps the versions that were already finished.

## A whole character, start to finish

Type these one at a time, and look at the result before the next:

1. > Imagine a lore entry for a character named mora, "Mora the Lamplighter", who keeps the garage's lanterns burning. Short.
2. > Write 3 long prompts for a full-body character picture of Mora, using the lore. Plain background, standing.
3. > Use the first one. Make 4 versions named mora, with a transparent background.
4. > I approve v002. Make a portrait named portrait-mora using it as the reference.
5. > Make a sprite set named mora from mora@v002, and draw the east and west views.
6. > I approve both. Animate move in both directions, 8 frames.
7. > I approve both walks. Download the sheet and JSON into public/sprites.
8. > Generate a sound named mora-lantern: a small brass lantern swinging and squeaking softly, 2 seconds, 3 versions.
