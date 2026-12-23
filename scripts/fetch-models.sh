#!/usr/bin/env bash
# Download Forge Assets' ComfyUI models and verify each against Hugging Face's SHA-256.
# Usage: scripts/fetch-models.sh [image] [music] [sfx] [rmbg]   (no arguments = all)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODELS="$ROOT/data/comfyui/models"
HF=https://huggingface.co
# Copied from a local cache when present, otherwise downloaded at the same commit.
BIREFNET_REV=e2bf8e4460fc8fa32bba5ea4d94b3233d367b0e4
BIREFNET_SRC=/home/markunn/ssd512/Projects/llama-cpp-only-cpu/models/models--ZhengPeng7--BiRefNet/snapshots/$BIREFNET_REV/model.safetensors
BIREFNET_SHA=9ab37426bf4de0567af6b5d21b16151357149139362e6e8992021b8ce356a154

if [[ -f "$ROOT/.env" ]]; then set -a; . "$ROOT/.env"; set +a; fi
auth=()
[[ -n "${HF_TOKEN:-}" ]] && auth=(-H "Authorization: Bearer $HF_TOKEN")

groups=("$@")
[[ ${#groups[@]} -eq 0 ]] && groups=(image music sfx rmbg)
want() { local g; for g in "${groups[@]}"; do [[ $g == "$1" ]] && return 0; done; return 1; }

expected_sha() {
  curl -sfIL "${auth[@]}" "$HF/$1" | tr -d '\r' \
    | awk -F'"' 'tolower($0) ~ /^x-linked-etag:/ {print $2; exit}'
}

verify() {
  local file=$1 sha=$2 got
  echo "  checking $(basename "$file") ..."
  got=$(sha256sum "$file" | cut -d' ' -f1)
  if [[ $got != "$sha" ]]; then
    echo "  MISMATCH: expected $sha, got $got. Delete the file and run again." >&2
    exit 1
  fi
  echo "  ok $sha"
}

fetch() {
  local repo_path=$1 dest="$MODELS/$2" sha
  mkdir -p "$(dirname "$dest")"
  sha=$(expected_sha "$repo_path")
  [[ -n $sha ]] || { echo "Cannot read the hash for $repo_path" >&2; exit 1; }
  if [[ -f $dest ]] && [[ $(sha256sum "$dest" | cut -d' ' -f1) == "$sha" ]]; then
    echo "have $2"; return
  fi
  echo "get  $2"
  curl -fL -C - --retry 5 "${auth[@]}" -o "$dest" "$HF/$repo_path"
  verify "$dest" "$sha"
}

mkdir -p "$MODELS"/{diffusion_models,text_encoders,vae,checkpoints,background_removal} \
         "$ROOT"/data/comfyui/{output,input,user,temp}

if want image; then
  fetch black-forest-labs/FLUX.2-klein-4b-fp8/resolve/main/flux-2-klein-4b-fp8.safetensors diffusion_models/flux-2-klein-4b-fp8.safetensors
  fetch Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/text_encoders/qwen_3_4b.safetensors text_encoders/qwen_3_4b.safetensors
  fetch Comfy-Org/Flux-2-Klein-4B/resolve/main/split_files/vae/flux2-vae.safetensors vae/flux2-vae.safetensors
fi
if want music; then
  fetch Comfy-Org/ace_step_1.5_ComfyUI_files/resolve/main/checkpoints/ace_step_1.5_turbo_aio.safetensors checkpoints/ace_step_1.5_turbo_aio.safetensors
fi
if want sfx; then
  fetch Comfy-Org/stable-audio-3/resolve/main/checkpoints/stable_audio_3_small_sfx.safetensors checkpoints/stable_audio_3_small_sfx.safetensors
  fetch Comfy-Org/stable-audio-3/resolve/main/text_encoders/t5gemma_b_b_ul2.safetensors text_encoders/t5gemma_b_b_ul2.safetensors
fi
if want rmbg; then
  dest="$MODELS/background_removal/birefnet.safetensors"
  if [[ ! -f $dest && -f $BIREFNET_SRC ]]; then
    echo "copy background_removal/birefnet.safetensors"
    cp "$BIREFNET_SRC" "$dest"
  elif [[ ! -f $dest ]]; then
    echo "get  background_removal/birefnet.safetensors"
    curl -fL -C - --retry 5 "${auth[@]}" -o "$dest" "$HF/ZhengPeng7/BiRefNet/resolve/$BIREFNET_REV/model.safetensors"
  fi
  verify "$dest" "$BIREFNET_SHA"
fi

echo "Done. Free space left: $(df -h "$MODELS" | awk 'NR==2{print $4}')"
