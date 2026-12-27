"""Speaks text with Qwen3-TTS. Local only: there is no login.

GET  /health   {"ok": true, "loaded": "design" | "speak" | null}
POST /design   {text, voice, seed}                  a new voice made from a description
POST /speak    {text, sample, sampleText, seed}     the voice of a WAV sample (base64) and the words said in it
POST /unload   gives the graphics card back
Speech comes back as WAV.
"""
import base64
import gc
import hashlib
import io
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
import soundfile as sf
import torch
from qwen_tts import Qwen3TTSModel

MODELS = os.environ.get("TTS_MODELS", "/models")
FOLDERS = {"design": "Qwen3-TTS-12Hz-1.7B-VoiceDesign", "speak": "Qwen3-TTS-12Hz-1.7B-Base"}
LANGUAGE = "English"
TOKENS_PER_SECOND = 12.5
MAX_BODY = 16 * 1024 * 1024
MAX_TEXT = 1000

lock = threading.Lock()
loaded = {"kind": None, "model": None, "sample": None, "prompt": None}


class BadRequest(Exception):
    pass


class RanOn(Exception):
    pass


def unload():
    loaded.update(kind=None, model=None, sample=None, prompt=None)
    gc.collect()
    torch.cuda.empty_cache()


def use(kind):
    if loaded["kind"] != kind:
        unload()
        started = time.time()
        model = Qwen3TTSModel.from_pretrained(
            os.path.join(MODELS, FOLDERS[kind]), device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
        loaded.update(kind=kind, model=model)
        print(f"loaded {kind} in {time.time() - started:.1f} s", flush=True)
    return loaded["model"]


def field(body, name, longest):
    value = body.get(name)
    if not isinstance(value, str) or not value.strip() or len(value) > longest:
        raise BadRequest(f"{name} must be text of 1 to {longest} characters")
    return value.strip()


def generate(kind, body):
    text = field(body, "text", MAX_TEXT)
    seed = body.get("seed")
    if not isinstance(seed, int) or not 0 <= seed < 2**63:
        raise BadRequest("seed must be a whole number from 0")
    if kind == "design":
        voice = field(body, "voice", 1000)
    else:
        sample, sample_text = field(body, "sample", MAX_BODY), field(body, "sampleText", MAX_TEXT)
    # Room for a very slow reader. A model that misses its own ending would otherwise babble on.
    limit = int((len(text) / 5 + 6) * TOKENS_PER_SECOND)
    model = use(kind)
    torch.manual_seed(seed)
    if kind == "design":
        wavs, rate = model.generate_voice_design(text=text, instruct=voice, language=LANGUAGE, max_new_tokens=limit)
    else:
        key = hashlib.sha256((sample + sample_text).encode()).hexdigest()
        if loaded["sample"] != key:
            try:
                wave, sample_rate = sf.read(io.BytesIO(base64.b64decode(sample, validate=True)), dtype="float32")
            except Exception as e:
                raise BadRequest(f"sample is not a WAV file: {e}")
            if wave.ndim > 1:
                wave = wave.mean(axis=1)
            loaded.update(sample=key, prompt=model.create_voice_clone_prompt(ref_audio=(wave, sample_rate), ref_text=sample_text))
        torch.manual_seed(seed)
        wavs, rate = model.generate_voice_clone(
            text=text, language=LANGUAGE, voice_clone_prompt=loaded["prompt"], non_streaming_mode=True, max_new_tokens=limit)
    wave = np.asarray(wavs[0], dtype=np.float32)
    if len(wave) / rate >= (limit - 2) / TOKENS_PER_SECOND:
        raise RanOn("The model did not stop at the end of the text.")
    out = io.BytesIO()
    sf.write(out, wave, rate, format="WAV", subtype="PCM_24")
    return out.getvalue(), len(wave) / rate


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/health":
            return self.reply(404, {"error": "Not found."})
        self.reply(200, {"ok": True, "loaded": loaded["kind"]})

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                self.close_connection = True
                return self.reply(413, {"error": "The request is too big."})
            raw = self.rfile.read(length)
            if self.path == "/unload":
                with lock:
                    unload()
                return self.reply(200, {"ok": True})
            if self.path not in ("/design", "/speak"):
                return self.reply(404, {"error": "Not found."})
            try:
                body = json.loads(raw)
            except ValueError:
                raise BadRequest("The request is not JSON.")
            if not isinstance(body, dict):
                raise BadRequest("The request must be a JSON object.")
            with lock:
                started = time.time()
                wav, seconds = generate(self.path[1:], body)
                peak = torch.cuda.max_memory_allocated() / 2**30
                print(f"{self.path[1:]}: {seconds:.1f} s of speech in {time.time() - started:.1f} s, peak {peak:.1f} GiB", flush=True)
            self.reply(200, wav, "audio/wav")
        except BadRequest as e:
            self.reply(400, {"error": str(e)})
        except RanOn as e:
            self.reply(422, {"error": str(e)})
        except torch.cuda.OutOfMemoryError:
            with lock:
                unload()
            self.reply(507, {"error": "Ran out of video memory."})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            print(f"error: {type(e).__name__}: {e}", flush=True)
            self.reply(500, {"error": f"{type(e).__name__}: {e}"[:300]})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8092), Handler).serve_forever()
