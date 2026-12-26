# Stage 4 results: maps

Run on 2026-12-23 on the asset computer (RTX 3060 12 GB), through the service API.

## How a map is made (final: two passes)

1. **Layout pass.** The areas and paths become a plain guide picture ([example](../data/forge/library/maps/ashen-vale/v013/guide.png)): each area filled with its own colour, paths as dark lines. It goes to FLUX.2 klein 4B as a reference image. The prompt names each area by colour and rough position (*"The red area at the top left becomes rocky hills with a glowing cave mouth."*) and ends with *"No text, no letters, no labels, no numbers, no legend, no compass, no frame."* Saved as `layout-pass.png`.
2. **Place passes.** For each place, a square of 25% of the width is cut out around it and enlarged to 768×768. A circle of 4% of the width at the place is marked to be repainted ([map-place.json](../workflows/map-place.json): `SetLatentNoiseMask`), with a prompt for that place alone (*"A detail of a hand-drawn top-down regional map: ruined stone watchtower, seen from above, small, …"*). The result is shrunk back and pasted with a soft edge. Because only that circle changes, the place cannot land outside its 5% ring.
3. Saved per version: `original.png` (the finished map), `final.webp`, `guide.png`, `layout-pass.png`, `layout.json`, `overlay.png`, `workflow.json` (layout pass), `workflow-places.json` (each place's graph, seed and prompt), `record.json`.

The overlay draws the layout over the art: area outlines, the paths dashed, and a yellow ring around each place whose radius is 5% of the picture's width. A place passes when its feature sits inside its ring. The preview in `asset_get` and the web page is the overlay; the web page's detail view switches between Art, Overlay and Guide.

Maps use their own style text, `config/house-style-maps.txt` at the time, now the Maps field of a [concept](concepts.md). The image style's "cyan rune glow" made glowing letter-like runes on two of the first four maps (world-map v002 and v004), and maps must contain no writing.

## Results with the final method

| Map | Versions | Every place inside its 5% ring | Areas and paths | Writing | Time each |
|---|---|---|---|---|---|
| world-map (the spec's example, 1 place) | v013–v016 | 4 of 4 | all in place | none seen | 26 s |
| ashen-vale (6 places, 3 areas, 2 paths) | v013–v016 | 4 of 4 | all in place | none seen | 55 s |

Same seeds as the earlier rounds. Judged by eye on the overlays and on a full-size crop of ashen-vale v013: no visible seams; the watchtower, campfire with hunters, mine entrance, lit workshop and bridge are each clear. The spec's rule (at least half the results with every place within 5%) is met, so no control model is needed.

Trade-offs: places come out small (they fit a circle of 4% of the width), and the layout pass sometimes adds its own extra ruins or roads when the prompt invites them ("forests and ruins"). The game's clickable places are only the ones in the layout.

Earlier world-map rounds, one pass each: v001–v004 (image style; runes on v002 and v004), v005–v008 (black dots), v009–v012 (coloured squares). All had the workshop in its ring.

## How we got here: one-pass tries on the 6-place map

This goes beyond the spec, to see how the method holds up on a realistic region map (ashen-vale, same seeds each round).

| Round | Guide for places | Areas | Places drawn in their ring | Versions with every place in its ring |
|---|---|---|---|---|
| v001–v004 | black dots | all 3 in place | about half; the rest drawn nearby, black dots left in the art | 0 of 4 |
| v005–v008 | small coloured squares | all 3 in place | 4–5 of 6; the camp and bridge are the weak ones | 0 of 4 |
| v009–v012 | larger squares, places first in the prompt | all 3 in place | worse: big flat purple patches | 0 of 4 |
| **v013–v016** | **two passes (final)** | all 3 in place | **6 of 6** | **4 of 4** |

The usual failure in the final method: a place's square is left as a dull coloured patch, or the feature is drawn just outside its ring. The camp ended up as a tent outside its ring or inside the forest.

With one pass, crowded maps failed the spec's rule. An automatic check for leftover squares also failed (the model repaints them in muted colours) and was removed. Painting places separately fixed both problems.

## Tests

34 pass (`make svc-test`). The map tests check that each place is painted only inside its circle and nothing changes at the edge of the 5% ring, that there is one layout pass plus one pass per place, that the guide has the right colours at the right positions, that the prompt names each shape, that the guide is sent as the reference, that all files are written, and that bad layouts are refused (repeated ids, positions outside 0–1, empty layout, bad ids).

## Control model research (2026-12-23, nothing downloaded)

FLUX.2 klein has no ControlNet. The FLUX.2 one ([alibaba-pai/FLUX.2-dev-Fun-Controlnet-Union](https://huggingface.co/alibaba-pai/FLUX.2-dev-Fun-Controlnet-Union)) is for FLUX.2 dev, which is non-commercial.

The candidate that fits: **Z-Image Turbo** (6B, 8 steps) with **Z-Image-Turbo Fun ControlNet Union 2.1**.

| File | Size | Licence | Source |
|---|---|---|---|
| `z_image_turbo_bf16.safetensors` | 12.31 GB | Apache-2.0 | [Comfy-Org/Z-Image-Turbo](https://huggingface.co/Comfy-Org/Z-Image-Turbo), repack of [Tongyi-MAI/Z-Image-Turbo](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo) |
| `ae.safetensors` (VAE) | 0.34 GB | Apache-2.0 (repo tag) | Comfy-Org/Z-Image-Turbo |
| `qwen_3_4b.safetensors` (text encoder) | already here | Apache-2.0 | same file as ours, SHA-256 starts `6c671498` |
| `Z-Image-Turbo-Fun-Controlnet-Union-2.1-2601-8steps.safetensors` | 6.71 GB | Apache-2.0 | [alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1](https://huggingface.co/alibaba-pai/Z-Image-Turbo-Fun-Controlnet-Union-2.1) |
| `…-lite-2601-8steps.safetensors` (weaker control, smaller) | 2.02 GB | Apache-2.0 | same |

- Download: about 19.4 GB (21.4 GB with the lite ControlNet as a fallback). 319 GB free on the SSD. None of the repos are gated.
- Control types: Canny, HED, Depth, Pose, MLSD, Scribble (2601 models), Gray (2602). No segmentation, so the guide would be drawn as line art (area outlines and paths) and used as scribble or canny.
- ComfyUI v0.49.0 already has the nodes (`ModelPatchLoader`, `ZImageFunControlnet` in `comfy_extras/nodes_model_patch.py`) and recognises the 2.x layout.
- Memory (not tested): the bf16 model and the full ControlNet together are more than 12 GB. ComfyUI would load the model at fp8 (about 6 GB) and keep part of the ControlNet in system RAM, which is slower. The lite ControlNet fits on the card. The nvfp4 file needs a newer card than the RTX 3060.
- What control does not solve: it holds shapes and lines, but it does not tell the model which place is which. Places would still be named by position in the prompt.

Not needed in the end: the two-pass method (above) meets the spec's rule with the models already here. Kept for reference if maps ever need tighter shapes.
