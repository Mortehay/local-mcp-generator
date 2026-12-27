#!/usr/bin/env bash
# Download Forge Assets' ComfyUI models and verify each against Hugging Face's SHA-256.
# Usage: scripts/fetch-models.sh [image] [music] [sfx] [rmbg] [turn] [animate] [3d] [voice]   (no arguments = image, music, sfx and rmbg)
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

# Speech models are whole directories, at a fixed commit.
VOICES="$MODELS/tts"
fetch_voice() {
  local name=$1 rev=$2 sha=$3 dir="$VOICES/$1" base="$HF/Qwen/$1/resolve/$2" f
  mkdir -p "$dir/speech_tokenizer"
  for f in config.json generation_config.json merges.txt preprocessor_config.json tokenizer_config.json vocab.json \
           speech_tokenizer/{config,configuration,preprocessor_config}.json; do
    curl -sfL --retry 5 "${auth[@]}" -o "$dir/$f" "$base/$f"
  done
  fetch_voice_weights "$base/model.safetensors" "$dir/model.safetensors" "$sha"
  fetch_voice_weights "$base/speech_tokenizer/model.safetensors" "$dir/speech_tokenizer/model.safetensors" "$VOICE_CODEC_SHA"
}
fetch_voice_weights() {
  local url=$1 dest=$2 sha=$3
  if [[ -f $dest ]] && [[ $(sha256sum "$dest" | cut -d' ' -f1) == "$sha" ]]; then echo "have ${dest#"$VOICES/"}"; return; fi
  echo "get  ${dest#"$VOICES/"}"
  curl -fL -C - --retry 5 "${auth[@]}" -o "$dest" "$url"
  verify "$dest" "$sha"
}

mkdir -p "$MODELS"/{diffusion_models,text_encoders,vae,checkpoints,background_removal,loras,clip_vision,geometry_estimation} \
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
if want turn; then
  fetch Comfy-Org/Qwen-Image-Edit_ComfyUI/resolve/main/split_files/diffusion_models/qwen_image_edit_2511_fp8mixed.safetensors diffusion_models/qwen_image_edit_2511_fp8mixed.safetensors
  fetch Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors
  fetch Comfy-Org/Qwen-Image_ComfyUI/resolve/main/split_files/vae/qwen_image_vae.safetensors vae/qwen_image_vae.safetensors
  fetch fal/Qwen-Image-Edit-2511-Multiple-Angles-LoRA/resolve/main/qwen-image-edit-2511-multiple-angles-lora.safetensors loras/qwen-image-edit-2511-multiple-angles-lora.safetensors
  fetch lightx2v/Qwen-Image-Edit-2511-Lightning/resolve/main/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors loras/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors
fi
if want animate; then
  fetch Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors
  fetch Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors
  fetch Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors
  fetch Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors
  fetch Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors
  fetch Comfy-Org/Wan_2.2_ComfyUI_Repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors vae/wan_2.1_vae.safetensors
fi
if want 3d; then
  fetch Comfy-Org/TRELLIS.2/resolve/main/diffusion_models/trellis_2_int8_convrot.safetensors diffusion_models/trellis_2_int8_convrot.safetensors
  fetch Comfy-Org/TRELLIS.2/resolve/main/clip_vision/dino_v3_vit_l.safetensors clip_vision/dino_v3_vit_l.safetensors
  fetch Comfy-Org/TRELLIS.2/resolve/main/vae/trellis_2_shape_vae_bf16.safetensors vae/trellis_2_shape_vae_bf16.safetensors
  fetch Comfy-Org/TRELLIS.2/resolve/main/vae/trellis_2_texture_vae_bf16.safetensors vae/trellis_2_texture_vae_bf16.safetensors
  fetch Comfy-Org/Pixal3D/resolve/main/diffusion_models/pixal3d_int8_convrot.safetensors diffusion_models/pixal3d_int8_convrot.safetensors
  fetch Comfy-Org/Pixal3D/resolve/main/clip_vision/dino_v3_L_naf_fp32.safetensors clip_vision/dino_v3_L_naf_fp32.safetensors
  fetch Comfy-Org/MoGe/resolve/main/geometry_estimation/moge_2_vitl_normal_fp16.safetensors geometry_estimation/moge_2_vitl_normal_fp16.safetensors
fi
if want voice; then
  VOICE_CODEC_SHA=836b7b357f5ea43e889936a3709af68dfe3751881acefe4ecf0dbd30ba571258
  fetch_voice Qwen3-TTS-12Hz-1.7B-VoiceDesign 5ecdb67327fd37bb2e042aab12ff7391903235d3 391e8db219f292c515297cdceeb43e4eae67cdde35fa57e79a6a8a532fca0522
  # Both models use the same sound decoder: share the file instead of downloading it twice.
  mkdir -p "$VOICES/Qwen3-TTS-12Hz-1.7B-Base/speech_tokenizer"
  ln -f "$VOICES"/Qwen3-TTS-12Hz-1.7B-{VoiceDesign,Base}/speech_tokenizer/model.safetensors
  fetch_voice Qwen3-TTS-12Hz-1.7B-Base fd4b254389122332181a7c3db7f27e918eec64e3 38fc7fc51c5e776e840414b6fd443962e9411b9654888fd7913e4da643cb857c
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
