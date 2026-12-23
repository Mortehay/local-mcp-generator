#!/usr/bin/env python3
"""Run one saved workflow on ComfyUI by hand and measure it.

Usage:
  scripts/comfy-run.py workflows/image.json --set prompt.text="..." --set noise.noise_seed=42 \
      --out data/stage1 [--upload some.png] [--cold]

--set node.input=value   fill a named value (numbers and true/false are parsed)
--upload FILE            upload an image first; use @upload in a --set value to refer to it
--cold                   unload all models first, so the time includes loading
Prints one JSON line: time, peak card memory, peak container RAM, output files.
"""
import argparse, json, pathlib, subprocess, sys, threading, time, uuid
import urllib.error, urllib.parse, urllib.request

COMFY = "http://127.0.0.1:8188"


def call(path, data=None, ctype="application/json"):
    req = urllib.request.Request(COMFY + path, data=data, headers={"Content-Type": ctype} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        sys.exit(f"ComfyUI {e.code} on {path}: {e.read().decode(errors='replace')[:2000]}")


def upload(path):
    boundary = uuid.uuid4().hex
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{pathlib.Path(path).name}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n").encode() + pathlib.Path(path).read_bytes() + \
           f"\r\n--{boundary}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{boundary}--\r\n".encode()
    return json.loads(call("/upload/image", body, f"multipart/form-data; boundary={boundary}"))["name"]


def parse(v):
    if v in ("true", "false"):
        return v == "true"
    for t in (int, float):
        try:
            return t(v)
        except ValueError:
            pass
    return v


class Peak(threading.Thread):
    """Polls card memory (nvidia-smi) and the container's RAM (cgroup) while a job runs."""

    def __init__(self):
        super().__init__(daemon=True)
        self.vram = 0
        self.stop = threading.Event()
        cid = subprocess.run(["docker", "inspect", "-f", "{{.Id}}", "forge-comfyui"],
                             capture_output=True, text=True).stdout.strip()
        self.cg = pathlib.Path(f"/sys/fs/cgroup/system.slice/docker-{cid}.scope/memory.current")
        self.ram = 0

    def run(self):
        while not self.stop.is_set():
            out = subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                                 capture_output=True, text=True).stdout.split()
            if out:
                self.vram = max(self.vram, int(out[0]))
            if self.cg.exists():
                self.ram = max(self.ram, int(self.cg.read_text()))
            time.sleep(0.25)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("workflow")
    ap.add_argument("--set", action="append", default=[])
    ap.add_argument("--upload")
    ap.add_argument("--out", default="data/stage1")
    ap.add_argument("--cold", action="store_true")
    ap.add_argument("--timeout", type=int, default=900)
    a = ap.parse_args()

    wf = json.loads(pathlib.Path(a.workflow).read_text())
    uploaded = upload(a.upload) if a.upload else None
    for s in a.set:
        key, val = s.split("=", 1)
        node, inp = key.split(".", 1)
        wf[node]["inputs"][inp] = uploaded if val == "@upload" else parse(val)

    if a.cold:
        call("/free", json.dumps({"unload_models": True, "free_memory": True}).encode())
        time.sleep(3)
    base = int(subprocess.run(["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                              capture_output=True, text=True).stdout.split()[0])

    peak = Peak()
    peak.start()
    t0 = time.monotonic()
    pid = json.loads(call("/prompt", json.dumps({"prompt": wf, "client_id": "stage1"}).encode()))["prompt_id"]
    while True:
        h = json.loads(call(f"/history/{pid}")).get(pid)
        if h and h.get("status", {}).get("completed") is not None and (h["status"]["completed"] or h["status"].get("status_str") == "error"):
            break
        if time.monotonic() - t0 > a.timeout:
            call("/interrupt", b"{}")
            sys.exit(f"timeout after {a.timeout}s")
        time.sleep(0.5)
    took = time.monotonic() - t0
    peak.stop.set()
    peak.join()

    if h["status"].get("status_str") == "error":
        msgs = [m for m in h["status"].get("messages", []) if m[0] == "execution_error"]
        print(json.dumps({"ok": False, "error": msgs[-1][1] if msgs else h["status"]}, indent=1))
        sys.exit(1)

    out = pathlib.Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    files = []
    for node_out in h["outputs"].values():
        for item in node_out.get("images", []) + node_out.get("audio", []):
            q = urllib.parse.urlencode({k: item[k] for k in ("filename", "subfolder", "type")})
            dest = out / item["filename"]
            dest.write_bytes(call(f"/view?{q}"))
            files.append(str(dest))
    print(json.dumps({"ok": True, "workflow": a.workflow, "seconds": round(took, 1),
                      "card_mib_before": base, "card_mib_peak": peak.vram,
                      "container_ram_gib_peak": round(peak.ram / 2**30, 2), "files": files}))


if __name__ == "__main__":
    main()
