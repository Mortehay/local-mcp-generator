# ComfyUI setup for Forge Assets (Docker)

You run these steps yourself. Facts were checked on 2026-12-23.

- **How it runs:** ComfyUI v0.49.0 runs in a Docker container, defined in this project's [docker-compose.yml](../docker-compose.yml) and [docker/comfyui/Dockerfile](../docker/comfyui/Dockerfile).
- **What stays untouched:** nothing goes onto the host system, and the `llama-cpp-only-cpu` project stays as it is.
- **Graphics card:** Docker already reaches it through the NVIDIA container toolkit. No driver or CUDA changes are needed.
- **Access:** ComfyUI is published on `127.0.0.1:8188` only. It has no login, so it must never be reachable from the network.
- **Disk:** models go in `data/comfyui/models/`, which git ignores, so rebuilding the image never re-downloads them.
  - About 26 GB of models.
  - About 8–10 GB for the image, mostly PyTorch.
  - The SSD has 345 GB free.

## 1. Accept the licences first (you, in a browser)

Only Stable Audio needs this. All the other models are Apache 2.0 or MIT.

1. Accept the terms on the Hugging Face page for https://huggingface.co/stabilityai/stable-audio-3-small-sfx.
2. Register for commercial use at https://stability.ai/community-license. This is free while yearly revenue is under USD 1M.
3. Note for when the game ships: the licence requires the text "Powered by Stability AI" and a notice file. You can't use the sounds to train another generative model.

If you'd rather not register yet, skip `make models-sfx` in step 2. Sound effects will then be missing until you do.

## 2. Models

All commands run from the project root. Run `make` on its own to list them all; they're defined in [Makefile](../Makefile).

```bash
make models                          # everything
make models GROUPS="image music rmbg"   # everything except sound effects
make models-image                    # or one group at a time: models-music, models-sfx, models-rmbg
```

The download script, [scripts/fetch-models.sh](../scripts/fetch-models.sh):
- reads `HF_TOKEN` from `.env` and never prints it ([.env.example](../.env.example) says how to create both);
- resumes broken downloads;
- skips files it already has;
- checks every file's SHA-256 against Hugging Face, and stops if one doesn't match.

You can run it again at any time.

Three groups are left out of a plain `make models`, and have their own commands: `make models-turn` and `make models-animate` for sprites, `make models-3d` for 3D models.

**Speech** also needs its own server, because Qwen3-TTS doesn't run in ComfyUI:

```bash
make models-voice   # Qwen3-TTS VoiceDesign and Base, Apache 2.0, 8.4 GB
make tts-build      # once: builds the server
make tts-up         # starts it; it listens only on this computer, port 8092
```

It holds no card memory until the first speech job, and gives the memory back when another kind of job needs the card.

| Group | Model | Licence | Download |
|---|---|---|---|
| `image` | FLUX.2 klein 4B fp8 + Qwen3 4B encoder + FLUX.2 VAE | Apache 2.0 | 12.45 GB |
| `music` | ACE-Step 1.5 turbo, all-in-one | MIT | 10.03 GB |
| `sfx` | Stable Audio 3 small-sfx + T5Gemma encoder | Stability Community (+ Gemma terms) | 3.46 GB |
| `rmbg` | BiRefNet | MIT | 0 (copy), or 0.44 GB |
| | **Total** | | **25.94 GB** |

### Model pages on Hugging Face

The **original** page is where the publisher states the licence. The **download** page is the repo the file comes from, repacked for ComfyUI. Licences were read from the Hugging Face API on 2026-12-23.

| File | Original (licence) | Download from |
|---|---|---|
| `flux-2-klein-4b-fp8.safetensors` | [black-forest-labs/FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) (Apache 2.0) | [black-forest-labs/FLUX.2-klein-4b-fp8](https://huggingface.co/black-forest-labs/FLUX.2-klein-4b-fp8) (Apache 2.0) |
| `qwen_3_4b.safetensors` | [Qwen/Qwen3-4B](https://huggingface.co/Qwen/Qwen3-4B) (Apache 2.0) | [Comfy-Org/Flux-2-Klein-4B](https://huggingface.co/Comfy-Org/Flux-2-Klein-4B) (Apache 2.0) |
| `flux2-vae.safetensors` | [black-forest-labs/FLUX.2-klein-4B](https://huggingface.co/black-forest-labs/FLUX.2-klein-4B) (Apache 2.0) | [Comfy-Org/Flux-2-Klein-4B](https://huggingface.co/Comfy-Org/Flux-2-Klein-4B) (Apache 2.0) |
| `ace_step_1.5_turbo_aio.safetensors` | [ACE-Music/Ace-Step1.5](https://huggingface.co/ACE-Music/Ace-Step1.5) (MIT) | [Comfy-Org/ace_step_1.5_ComfyUI_files](https://huggingface.co/Comfy-Org/ace_step_1.5_ComfyUI_files) |
| `stable_audio_3_small_sfx.safetensors` | [stabilityai/stable-audio-3-small-sfx](https://huggingface.co/stabilityai/stable-audio-3-small-sfx) (Stability Community, gated) | [Comfy-Org/stable-audio-3](https://huggingface.co/Comfy-Org/stable-audio-3) |
| `t5gemma_b_b_ul2.safetensors` | [google/t5gemma-b-b-ul2](https://huggingface.co/google/t5gemma-b-b-ul2) (Gemma terms, gated) | [Comfy-Org/stable-audio-3](https://huggingface.co/Comfy-Org/stable-audio-3) |
| `birefnet.safetensors` | [ZhengPeng7/BiRefNet](https://huggingface.co/ZhengPeng7/BiRefNet) (MIT) | copied; same file as [Comfy-Org/BiRefNet](https://huggingface.co/Comfy-Org/BiRefNet) (MIT) |

**The VAE comes from the klein 4B repo, not FLUX.2-dev.** ComfyUI's FLUX.2 klein guide links `flux2-vae.safetensors` from [Comfy-Org/Flux-2-Dev](https://huggingface.co/Comfy-Org/Flux-2-Dev). That repo carries FLUX.2-dev's own licence ("other" on Hugging Face), not Apache 2.0. The copy in Comfy-Org/Flux-2-Klein-4B is a slightly different file, licensed Apache 2.0, so the script downloads that one.

Extra terms to accept: for `t5gemma_b_b_ul2`, Google's [Gemma terms](https://ai.google.dev/gemma/terms) apply alongside Stability's licence. They allow commercial use but forbid the uses listed in Google's prohibited use policy.

Comfy-Org's ACE-Step repo is tagged Apache 2.0, while the original is MIT. MIT from the publisher is the one that governs.

BiRefNet is copied from the file already on this computer when it's there. It's byte-identical to ComfyUI's own `birefnet.safetensors`, and the script checks its hash. The other project is only read from, never changed or linked to. On a computer without that file, the script downloads the same file (0.44 GB) from ZhengPeng7/BiRefNet at a fixed commit, and checks the same hash.

Not downloaded:
- FLUX.2 klein 9B: its licence doesn't allow commercial use.
- BRIA RMBG: same reason.
- MusicGen and AudioGen: same reason.

## 3. Build and start

```bash
make comfy-build     # first build downloads ~6 GB of Python packages
make comfy-up
make comfy-logs      # wait for "To see the GUI go to: http://0.0.0.0:8188", then Ctrl+C
```

The container runs as your user (UID 1000), so files in `data/` belong to you, not root. It restarts on its own after a reboot (`restart: unless-stopped`).

## 4. Check

```bash
make comfy-ps        # comfyui should become "healthy" within about two minutes
make comfy-check
```

[scripts/check-comfyui.sh](../scripts/check-comfyui.sh) checks three things, and prints `FAIL` with a hint for any that's wrong:
- ComfyUI answers on `127.0.0.1:8188`, and its version, PyTorch build and free video memory are shown;
- it sees the RTX 3060;
- port 8188 is open on this computer only, never on a network address.

It also lists which model files are present.

Leave it running and tell me it's up. I'll then do stage 1 through its API:
- make one image, one sound and one music track;
- record peak video memory and time for each.

Everyday commands:

| Do | Command |
|---|---|
| List all commands | `make` |
| Stop / start | `make comfy-stop` / `make comfy-start` |
| Restart (frees all video memory) | `make comfy-restart` |
| Remove the container (models and output stay) | `make comfy-down` |
| Logs | `make comfy-logs` |
| Shell inside the container | `make comfy-shell` |
| ComfyUI commit and PyTorch version | `make comfy-versions` |
| Rebuild after a version change | `make comfy-build comfy-up` |

The exact ComfyUI commit and every Python package version are recorded inside the image, in `/opt/ComfyUI/.forge-commit` and `.forge-pip-freeze.txt`. Asset records will use them.

## Later: the Forge Assets service (stage 2)

It will be a second service in the same [docker-compose.yml](../docker-compose.yml), so `ffmpeg` and Node.js live in its image rather than on the host.

It will use host networking. Docker's normal published ports skip the `ufw` firewall, which is why port 7860 of the other project is open to the whole network. With host networking:
- it listens on `192.168.0.217:8765`;
- `ufw` rules apply, so port 8765 can be opened only for the addresses in `MCP_RECEIVERS` in [.env](../.env) (comma-separated, now `192.168.0.247`);
- the service itself also refuses requests from any other address.
