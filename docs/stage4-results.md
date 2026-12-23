# Stage 4 results: maps

Run on 2026-12-23 on the asset computer (RTX 3060 12 GB), through the service API.

## How a map is made

1. The layout becomes a plain guide picture ([example](../data/forge/library/maps/world-map/v009/guide.png)): each area is filled with its own colour, paths are dark lines, and each place is a small square in its own colour.
2. The guide goes to FLUX.2 klein 4B as a reference image (the same reference path `generate_image` uses). The prompt names every shape by colour and rough position, for example *"The red area at the top left becomes rocky hills with a glowing cave mouth. The small green square in the centre becomes small stone workshop with a chimney, drawn right on that square."*, and ends with *"No text, no letters, no labels, no numbers, no legend, no compass, no frame."*
3. Saved per version: `original.png`, `final.webp`, `guide.png`, `layout.json`, `overlay.png`, `workflow.json`, `record.json`.

The overlay draws the layout over the art: area outlines, the paths dashed, and a yellow ring around each place whose radius is 5% of the picture's width. A place passes when its feature sits inside its ring. The preview in `asset_get` and the web page is the overlay; the web page's detail view switches between Art, Overlay and Guide.

Maps use their own style text, [config/house-style-maps.txt](../config/house-style-maps.txt), which you can edit. The image style's "cyan rune glow" made glowing letter-like runes on two of the first four maps (world-map v002 and v004), and maps must contain no writing.

## The spec's example map: 4 of 4 pass

world-map v009–v012 (seeds 192247667290361–364), made with the final code:

| Version | forge inside its 5% ring | caves inside the area | road follows the path | writing |
|---|---|---|---|---|
| v009 | yes | yes | yes | none seen |
| v010 | yes | yes | yes | none seen |
| v011 | yes | yes | yes | none seen |
| v012 | yes | yes | yes | none seen |

The four earlier tries also had the workshop in its ring every time (v001–v004 with the image style, v005–v008 with black dots for places). Judged by eye on the overlays; "none seen" is at full-picture viewing size.

Time: about 19 s per 1536×1024 map once the model is loaded, about 72 s for the first. Files: original 3.3 MB, final.webp 0.6 MB.

## A harder test: 6 places, 3 areas, 2 paths

This goes beyond the spec, to see how the method holds up on a realistic region map (ashen-vale, same seeds each round).

| Round | Guide for places | Areas | Places drawn in their ring | Versions with every place in its ring |
|---|---|---|---|---|
| v001–v004 | black dots | all 3 in place | about half; the rest drawn nearby, black dots left in the art | 0 of 4 |
| v005–v008 (final) | small coloured squares | all 3 in place | 4–5 of 6; the camp and bridge are the weak ones | 0 of 4 |
| v009–v012 | larger squares, places first in the prompt | all 3 in place | worse: big flat purple patches | 0 of 4 |

The usual failure in the final method: a place's square is left as a dull coloured patch, or the feature is drawn just outside its ring. The camp ended up as a tent outside its ring or inside the forest.

So for maps with many places, by the spec's rule (fewer than half the results with every place within 5%), this method fails. With one or two places it works.

I also tried an automatic check for squares left in the art. It doesn't work: the model repaints leftover squares in muted colours, so a colour match misses them. I removed it rather than ship a check that misses the cases it is for.

## What I suggest

- For now: ask for `count: 4` and keep the versions whose overlay is clean. Areas and paths are reliable; check the places.
- The spec's next step for crowded maps is a control model with a commercial licence. That needs research and a download, so it waits for your go-ahead.
- Another option without new models is to make the map in two passes: first areas and paths, then add places one or two at a time with the first result as the reference. Not tried yet.

## Tests

33 pass (`make svc-test`). The new map tests check that the guide has the right colours at the right positions, that the prompt names each shape, that the guide is sent as the reference, that all files are written, and that bad layouts are refused (repeated ids, positions outside 0–1, empty layout, bad ids).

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

A second option needs no download: two passes with FLUX.2 klein. First make the map from areas and paths (these already land reliably), then paint each place into a small masked circle at its position with only that place's description. Painting inside a mask means a place cannot end up outside its ring.
