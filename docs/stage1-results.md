# Stage 1 results: generation by hand

Date: 2026-12-23.
- **Setup:** ComfyUI v0.49.0 (commit `81ede54`), PyTorch 2.14.1+cu130, in Docker on the RTX 3060 12 GB.
- **How the jobs ran:** each one was queued with [scripts/comfy-run.py](../scripts/comfy-run.py), using the workflow files in [workflows/](../workflows/).
- **Where the files are:** outputs are in `data/stage1/` (git ignores that folder).

## Measurements

"Cold" means all models were unloaded first, so the time includes loading them from disk.

| Job | Workflow | Model | Run | Time | Card memory peak | Container RAM peak |
|---|---|---|---|---|---|---|
| Image 1024×1024, `rivet-beetle` | [image.json](../workflows/image.json) | FLUX.2 klein 4B fp8, 4 steps | cold | 58.2 s | 11.6 GB | 13.4 GB |
| Image 1024×1024, `teo` | same | same | warm | **8.1 s** | 11.8 GB | 13.5 GB |
| Sound, `wrench-hit`, 1 s | [sound.json](../workflows/sound.json) | Stable Audio 3 small-sfx, 8 steps | cold | 12.8 s | 2.8 GB | 4.5 GB |
| Music, `forge-theme`, 90 s | [music.json](../workflows/music.json) | ACE-Step 1.5 turbo AIO, 8 steps | cold | 56.1 s | 10.4 GB | 11.9 GB |
| Background removal, beetle | [rmbg.json](../workflows/rmbg.json) | BiRefNet | warm | 2.5 s | 3.1 GB | 3.3 GB |

**How to read the memory numbers:**
- "Card memory" is everything on the card, including about 1 GB the desktop uses.
- ComfyUI keeps models on the card while there's room. So the image peak (11.6–11.8 GB) shows ComfyUI filling the card, not the least memory the job needs. The 8 GB text encoder and 4 GB image model together don't fit, so ComfyUI moves parts to system RAM on its own.
- No job ran out of memory.

## What came out

- **`rivet-beetle`:** matches the prompt. Brass plates, gear housing, cyan headlight eyes, facing left, flat grey background, hand-inked style. One flaw: a faint, ghostly extra leg under the body.
- **`teo`:** good. Goggles, apron and a rune wrench. Two flaws:
  - He faces mostly forward rather than clearly right.
  - The top of the wrench has a few letter-like marks, despite "no text".
- **`wrench-hit`:**
  - Length: 1.11 s at 44.1 kHz stereo.
  - Peak: -11.3 dBFS.
  - Shape: a sharp start, a decay over about 0.35 s, then small crackles.
  - **You need to listen to it.**
- **`forge-theme`:**
  - Length: 90.0 s at 48 kHz stereo.
  - Level: peak 0.0 dBFS and average (RMS) -14.9 dBFS.
  - The first ~20 s are sparse, then a steady percussive rhythm.
  - The music ends at 83.9 s, followed by about 6 s of silence.
  - **You need to listen to it, and check for singing.**
- **Rivet Beetle cutout:** clean edges. The background and floor shadow are removed. The beetle's pixels are 254 out of 255, not 255, so finishing will round values close to solid or clear.

## Problems found and fixed

1. **Triton needs a C compiler.** PyTorch 2.14 runs some operations through Triton, which compiles a small C module at first use. The first image failed with "Failed to find C compiler". Fix: `gcc` was added to the image.
2. **The paid cloud-service nodes are switched off.** ComfyUI 0.49 includes nodes that call paid online services (Flux2Pro, ElevenLabs, Bria and others). The container now runs with `--offline`, which turns them off and stops the web page from contacting the internet.
3. **The background-removal output slot was wrong.** `RemoveBackground` has one output, the mask; my workflow used slot 1. Fixed to slot 0.

## Things stage 2 and later must handle

- **`avoid` does nothing on the distilled image model.** It runs at guidance 1, and the official workflow feeds it an empty "negative". Options: drop `avoid`, or fold it into the prompt as "without …". I recommend folding it into the prompt.
- **ComfyUI has no WAV output.** Audio is saved as FLAC (lossless) and converted to the "original WAV" during finishing, with no quality loss.
- **Sounds are at least 1 s long.** `EmptyLatentAudio` won't go below 1.0 s, and the spec allows 0.2 s. Shorter sounds will be generated at 1 s and trimmed during finishing.
- **Music can end early.** Finishing trims trailing silence before making the loop.
- **Music peaks at 0 dBFS.** Normalising to -16 LUFS needs a true-peak limiter set to -1 dB.
- **Instrumental music** uses lyrics `[Instrumental]`, as ACE-Step's own docs recommend. Whether ComfyUI keeps the singing out is checked by ear on five tracks in stage 3.
- **Multiple reference images** use one `ReferenceLatent` pair per image, following ComfyUI's FLUX.2 klein edit template. That's not built yet.
