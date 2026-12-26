# Stage 5 results: final checks

Date: 2026-12-23. Setup: ComfyUI v0.49.0, PyTorch 2.14.1+cu130, RTX 3060 12 GB.

## Automatic tests

`make svc-test`: **34 passed**, against a fake ComfyUI, no graphics card needed. `make svc-typecheck`: clean.

| Section 12 check | Test |
|---|---|
| Requests with no token or a wrong token are refused | `authentication › refuses requests with no token or a wrong token on every route` |
| Bad names, such as `../x`, are refused by every tool and file address | `names › are refused by every tool that takes one`, `names › are refused by file and reference addresses` |
| Jobs run one at a time and survive a restart | `jobs › run one at a time, in order…`, `jobs › survive a restart…` |
| ComfyUI being off gives a clear message | `ComfyUI off › gives a plain message` |
| A new version never replaces an old one | `versions › are never replaced by a new generation` |
| An uploaded file that only pretends to be an image is refused | `reference uploads › accept a real image and refuse files that only pretend to be one` |

The bad-name test now also covers `generate_map`, `generate_sound` and `generate_music`. Before stage 5 it called only the image and asset tools.

## On the real card

### Ten jobs in a row, mixing all types: passed

Twelve jobs were queued at once, in this order, so the models had to swap at almost every step:

| # | Job | Version | Time |
|---|---|---|---|
| 1 | image, `rivet-beetle`, transparent | v003 | 12 s |
| 2 | sound, `wrench-hit` | v003 | 14 s |
| 3 | music, `night-garage`, 60 s | v001 | 54 s |
| 4 | map, `world-map`, same request and seed as v013 | v017 | 47 s |
| 5 | image, `teo`, transparent | v001 | 12 s |
| 6 | sound, `stagger` | v003 | 13 s |
| 7 | music, `battle-theme`, 90 s loop | v002 | 72 s |
| 8 | image, `rivet-beetle`, same seed as #1 | v004 | 76 s |
| 9 | music, `rust-road`, 60 s | v001 | 73 s |
| 10 | map, `world-map`, same seed as #4 | v018 | 96 s |
| 11 | music, `brass-victory`, 30 s | v001 | 66 s |
| 12 | sound, `steam-hiss` | v004 | 21 s |

- All 12 finished. None failed or had to retry.
- Card memory peaked at 11.78 GB of 12 GB (`nvidia-smi`, once a second). That includes about 1 GB for the desktop.
- No "out of memory" line in either container's log.

`brass-victory` came out at 26.4 s instead of 30 s. The record says so in its note. That's the model ending early, not a failure.

### Same seed, same result: passed for every type

Decoded pixels compared by hash:

| Asset | Versions | Result |
|---|---|---|
| `rivet-beetle` original and cutout | v003 and v004 | identical |
| `world-map` | v013, v017 and v018; v013 was made 5 hours earlier | identical |

Audio was checked in stage 3:
- forge-theme v001 and v002: identical decoded sound.
- steam-hiss v002 and v003: identical decoded sound.

### Rivet Beetle with a clean transparent background: passed, with a flaw in the drawing

`rivet-beetle` v003, `transparent.png`, 836×872:
- All four corners are fully clear.
- Only 1.6% of pixels are partly see-through; these are the soft edges.
- No grey background is left between the legs, and there's no halo.

`teo` v001 is just as clean.

**The flaw:** the model read "dog-sized" as "dog-like". The beetle has a dog's face and nose.

**Fixed by rewording**, in v005–v008, seed 5150. All four came out as plain beetles with clean cutouts. The new request:
- prompt: "a large insect beetle about one metre long, six jointed insect legs, built from riveted brass plates and a car gear housing, two round headlight eyes glowing cyan, legs spread, standing, facing left";
- avoid: "dog, mammal head, fur, snout, nose".

Lesson: size comparisons with animals ("dog-sized", "horse-sized") bring in that animal's features. Give the size in metres.

| Version | Result |
|---|---|
| v005 | faint see-through ghost legs behind the body |
| **v006** | best, approved: clean, with mandibles and a long armoured shell |
| v007 | a "4"-like mark on the head |
| v008 | a faint ghost leg behind |

`teo` v001 also has small flaws:
- he holds two wrenches;
- the runes on the wrench look slightly like letters.

**Fixed by rewording**, in v002–v005, seed 7700. All four hold one wrench, with clean cutouts. The new request:
- prompt: "a young car mechanic with messy brown hair and brass goggles, leather apron, holding a single large wrench in his right hand, left hand empty and relaxed, the wrench engraved with glowing cyan abstract rune lines, standing ready, facing right";
- avoid: "second wrench, two wrenches, tools in both hands, letters, writing".

| Version | Result |
|---|---|
| **v002** | best, approved: turned to the right, one wrench, runes are boxed symbols rather than letters |
| v003 | looks left; the runes read like "77" |
| v004 | looks slightly left; grey T-shirt instead of the blue shirt |
| v005 | looks left; the runes look like a line of small writing |

"Facing right" is still weak: only one in four follows it.

### Five music tracks contain no singing: not checked

The assistant can't hear audio. All tracks ask ACE-Step for an instrumental: the service adds ", instrumental" to the tags. But only listening can confirm there's no singing.

Tracks to listen to:
- `night-garage` v001
- `battle-theme` v002
- `rust-road` v001
- `brass-victory` v001
- `forge-theme` v002
- `garage-calm` v001
- `dark-road` v001
- `boss-fight` v001

They're in the web page's Library tab, or under `data/forge/library/music/`.

### ComfyUI can't be reached from the other computer: passed, by a check on this computer

- `ss -ltn` shows ComfyUI listening on `127.0.0.1:8188` only.
- A request to `http://192.168.0.217:8188/` from this computer itself is refused (connection refused).
- A request to `127.0.0.1:8188` answers.

The game computer can't be used for this test. It's on 192.168.1.231, a different network, and can't reach this computer at all yet. Listening only on `127.0.0.1` means no other computer can connect, whatever the firewall says.

## Start at boot: set up, not tested with a reboot

- `systemctl is-enabled docker containerd`: both `enabled`.
- Both containers have the restart policy `unless-stopped`.
- The computer was not rebooted, so this wasn't tried for real. After your next reboot, run `make comfy-ps`: both should be up, and ComfyUI should become `healthy` within about two minutes.

## Other changes in this stage

- [README.md](../README.md): what the service does, commands, files, safety and licences.
- [docs/backup.md](backup.md): what to back up, how, and how to restore.
- [scripts/fetch-models.sh](../scripts/fetch-models.sh): if the local copy of BiRefNet is missing, the script downloads the same file. It's pinned to a commit and checked against the same SHA-256, which Hugging Face confirms. Before, a restore on a fresh disk would have failed at this step. Nothing was downloaded now.
- `config/house-style-figures.txt`, now part of the Forge & Fender [concept](concepts.md): "three-quarter side view" became "three-quarter view from slightly above", as the game-computer session asked for its isometric fight view.
