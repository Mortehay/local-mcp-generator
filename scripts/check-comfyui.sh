#!/usr/bin/env bash
# Check that ComfyUI is up, sees the RTX card, and listens on 127.0.0.1 only.
set -uo pipefail
cd "$(dirname "$0")/.."
URL=http://127.0.0.1:8188
fail=0
ok()  { echo "  ok   $*"; }
bad() { echo "  FAIL $*"; fail=1; }

echo "ComfyUI check"

if stats=$(curl -sf --max-time 5 "$URL/system_stats"); then
  ok "answers at $URL"
  python3 -I -c '
import json, sys
s = json.loads(sys.argv[1])
print("  info comfyui", s["system"].get("comfyui_version"), "python", s["system"]["python_version"].split()[0], "torch", s["system"].get("pytorch_version"))
for d in s["devices"]:
    free, total = d["vram_free"] / 2**30, d["vram_total"] / 2**30
    print("  info", d["name"] + ":", f"{free:.1f} of {total:.1f} GiB free")
' "$stats"
  grep -q "RTX 3060" <<<"$stats" && ok "sees the RTX 3060" || bad "the RTX 3060 is not in system_stats"
else
  bad "no answer at $URL (is it running? try: make comfy-ps / make comfy-logs)"
fi

listen=$(ss -ltnH 'sport = :8188' | awk '{print $4}')
if [[ -z $listen ]]; then
  bad "nothing listens on port 8188"
elif grep -qvE '^(127\.0\.0\.1|\[::1\]):8188$' <<<"$listen"; then
  bad "port 8188 is open beyond this computer: $(tr '\n' ' ' <<<"$listen")"
else
  ok "port 8188 is local-only ($(tr '\n' ' ' <<<"$listen"))"
fi

models=data/comfyui/models
for f in diffusion_models/flux-2-klein-4b-fp8.safetensors text_encoders/qwen_3_4b.safetensors \
         vae/flux2-vae.safetensors checkpoints/ace_step_1.5_turbo_aio.safetensors \
         checkpoints/stable_audio_3_small_sfx.safetensors text_encoders/t5gemma_b_b_ul2.safetensors \
         background_removal/birefnet.safetensors; do
  [[ -f $models/$f ]] && ok "model $f" || echo "  miss model $f (make models)"
done

exit $fail
