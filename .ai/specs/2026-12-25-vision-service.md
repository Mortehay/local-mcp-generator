# Vision service: recognise what a camera sees, with models you can switch and compare

Status: **approved; stages 1 and 2 are built, and stage 3 (live camera) works with a test clip** in [local-vision-service](../../../local-vision-service/README.md). small-vision-llm draws the boxes on its `vision-service` branch, tested with a clip. Still open: a real camera, the laptop, and MCP tools (stage 4).

## Goal

Run several vision models on the asset computer (RTX 3060 12 GB), so the owner can find out what they are good at, choose one for each task, and use them from [small-vision-llm](https://github.com/Mortehay/small-vision-llm) on the laptop, which is too slow to run them.

## Owner's decisions (2026-12-25)

- What to recognise isn't known yet. The first job is to test what the models can do.
- Several models, with switching, to see which is better for which purpose.
- The camera is on the home Wi-Fi to begin with.
- The other project is small-vision-llm.
- While a camera uses the card, image generation waits in the queue.

## What small-vision-llm does today

Read on 2026-12-25, last commit 2026-03-06.

- Reads a local webcam or an ESP32-CAM (MJPEG over HTTPS with a password), shows it on a web page, and saves about one snapshot a second.
- Names a SmolVLM-500M model but never calls it. There is no YOLO and no recognition yet. The "processed" video equals the raw one.
- `GET /streams` returns the saved camera passwords without a login, and any website may call it. To be fixed in that project before it is reachable from outside the home.

## Shape

```
Laptop                                  Asset computer
small-vision-llm  --- pictures --->  vision service  ---> detector (ONNX Runtime)
camera, web page  <-- boxes, text --  :8766          ---> vision LLM (llama.cpp)
                                         |
Claude Code  ------- MCP ----------------+---> Forge Assets queue: "may I have the card?"
```

- **A separate project and containers**, so a restart of one service doesn't stop the other. It has its own port (8766), token, web page and MCP address. All of it runs in Docker, with make targets, as here.
- **The camera stays with small-vision-llm.** Basic ESP32-CAM firmware serves one viewer at a time, so only one program should read the camera.
- **Pictures travel over HTTP or WebSocket, not MCP.** MCP is for asking and managing.
- **Forge Assets gets one small addition:** another local service can take a place in its queue and hold the card.

## Models

Sizes and licences read from Hugging Face on 2026-12-25. All are Apache 2.0, need no account, and allow commercial use.

**First set**

| Model | Task | Download | Source |
|---|---|---|---|
| RF-DETR Nano | boxes, fastest | 0.11 GB | `onnx-community/rfdetr_nano-ONNX`, `model.onnx` |
| RF-DETR Medium | boxes, more accurate | 0.12 GB | `onnx-community/rfdetr_medium-ONNX`, `model.onnx` |
| SmolVLM2 500M Video | quick look, yes or no | 0.55 GB | `ggml-org/SmolVLM2-500M-Video-Instruct-GGUF`, Q8_0 and its Q8_0 mmproj |
| SmolVLM2 2.2B | quick description | 2.5 GB | `ggml-org/SmolVLM2-2.2B-Instruct-GGUF`, Q8_0 and its Q8_0 mmproj |
| Qwen3-VL 4B | description, text, counting | 3.3 GB | `Qwen/Qwen3-VL-4B-Instruct-GGUF`, Q4_K_M and F16 mmproj |
| Qwen3-VL 8B | the same, best expected quality | 1.2 GB | only the F16 mmproj from `Qwen/Qwen3-VL-8B-Instruct-GGUF`; the 5 GB model file is already here for long prompts and is copied |

| Download | Size |
|---|---|
| Models | about 7.8 GB |
| llama.cpp server for NVIDIA cards (container image) | 2.7 GB, more once unpacked |
| Detector container: Python, ONNX Runtime, CUDA libraries | about 3 GB, an estimate |
| **Total** | **about 14 GB**; 232 GB of disk was free on 2026-12-24 |

An mmproj file is the part that lets a language model see pictures.

**Can be added later**

| Model | Why not now |
|---|---|
| Gemma 4 E4B, 5.6 GB, Apache 2.0 | A second opinion next to Qwen; worth adding if Qwen disappoints |
| D-FINE Small or Medium, under 0.1 GB, Apache 2.0 | Similar to RF-DETR; needs converting first |
| SAM 3, finds things by name | Its own licence terms, and its memory use on this card is unknown |
| Moondream 3 | Reported memory needs vary from 7 to 24 GB |
| YOLO | AGPL licence, which matters if the service is ever sold or shared |

RF-DETR knows only the 80 everyday things of the COCO list, such as person, cat, cup and car. For anything else, ask a vision LLM, or later train a detector.

**Adding a model** is one entry in `config/models.json`: name, kind (detector or vision LLM), files, checksums, licence and source. No code changes.

## Test bench

Built first, because it answers "what can it do?".

1. **Add clips or pictures** on the web page: from the camera or a phone. They are the fixed test material, so every model sees the same thing.
2. **Pick tasks and models**, then run. Each model runs over all the material before the next one loads.
3. **See the answers side by side**, with seconds per picture and card memory used.
4. **Mark each answer** right, partly right or wrong.
5. **Read the table**: score and speed for each model and task. Choose the winner for each task there.

| Starting task | What the model is asked |
|---|---|
| Find objects | boxes and names |
| Describe | what is in the picture, and what is happening |
| People | is anyone there, how many, what are they doing |
| Count | how many of a thing you name |
| Read text | labels, signs, screens |
| Compare | what changed between two pictures |
| Your own question | free text |

Detectors take part only in finding, people and counting.

Suggested material, 5 to 10 pictures or short clips each: an empty room, people, objects on a table, text, poor light, and something moving.

## Live camera

- A session names a camera and a task. The task decides the model, and it can be switched during the session.
- The detector looks at every picture it gets. The vision LLM looks when something new is detected, at a chosen interval, or when asked. If pictures arrive faster than they can be handled, old ones are dropped, so the answers stay current.
- small-vision-llm sends pictures over a WebSocket and gets boxes and text back, which it draws on its "processed" video.

**Sharing the card**

- A session takes a place in the Forge Assets queue. A job that is already running finishes first; that can take several minutes for a sprite.
- While a session runs, image, map, sound, music and sprite jobs wait. The queue shows "camera session" with the time left.
- A session ends when it is stopped, after 30 minutes unless extended, or 1 minute after the last picture.
- Test bench runs are ordinary jobs in the same queue.
- If Forge Assets is down, the vision service refuses to start on the card, because it can't tell whether the card is free.

## MCP tools

| Tool | Does |
|---|---|
| `vision_models` | the models, what they are for, and which is loaded |
| `vision_ask` | one picture and a question or task; returns text or boxes |
| `vision_look` | the latest picture from a running camera session, with an optional question |
| `vision_session_start`, `vision_session_stop` | starts or stops a session |
| `vision_events` | what was noticed, and when |
| `vision_set_task` | which model does which task |
| `bench_run`, `bench_results` | runs a comparison and returns its table |

## Safety and privacy

- Same rules as Forge Assets: token on every request, a list of allowed computers, home network only, model servers reachable only from this computer.
- Everything runs locally; no picture leaves the home network.
- Live pictures are not saved. Events keep one small picture for 7 days, and this can be turned off. Test material stays until deleted.
- Text seen in a picture is treated as data. It can't start a tool or change a setting.
- Access from the internet is not part of this. If it is needed later: a VPN, never an open port.

## Order of work

| Stage | Result | Done when |
|---|---|---|
| 1. Test bench | the first set of models, tasks, marking and the table | the owner has marked one full run and picked models |
| 2. Sharing the card | camera sessions and image jobs take turns | tests show neither runs while the other holds the card |
| 3. Live camera | sessions, and boxes in small-vision-llm | boxes follow a person on the page; speed and delay are measured |
| 4. MCP tools | all of the above from Claude Code | Claude answers "what does the camera see?" |
| 5. Later | alerts and rules, internet access, more models | planned after stage 1 shows what is useful |

Stage 1 runs through the queue too, in its simplest form: a benchmark takes the card like any other job.

Changes to small-vision-llm (stage 3) are made in that project, with the owner's agreement.

## Not known yet, measured in stage 1

- Real speed on this card. Published detector times are for other cards and leave out decoding and Wi-Fi.
- Card memory of each vision LLM with pictures. By file size, Qwen3-VL 8B should fit beside a detector.
- How long switching takes.
- Whether the ESP32-CAM picture is sharp enough for reading text.
- Whether the llama.cpp version used here runs all four vision LLMs.

## Questions for the owner

1. May the models and container images be downloaded: about 14 GB in all?
2. Where should the project live? Proposed: a new folder `local-vision-service` next to this one, with its own git repository.
3. The camera address in small-vision-llm, `192.168.0.195`, didn't answer on 2026-12-25. Is it switched off, or has its address changed? Needed for stage 3 only.
