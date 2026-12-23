# Stage 3 results: sound effects and music

Run on 2026-12-23 on the asset computer (RTX 3060 12 GB), through the service API.

## What each audio version contains

| File | What it is |
|---|---|
| `final.webm` | Opus in WebM, the file the game uses. Plays in Chrome, Firefox, Android and Safari 17.4+. |
| `final.m4a` | AAC, fallback for older iPhones. |
| `original.flac` | Untouched model output. Kept as the master, not shipped. |
| `loop-test.webm` | Loops only: the loop played three times, to listen for a click at the joins. |
| `waveform.png` | Picture of the finished sound; also the preview in the web page and `asset_get`. |
| `workflow.json`, `record.json` | Exact graph sent to ComfyUI, and the record (seed, models, loudness). |

Finishing, in order:
- Sound effects: mono 48 kHz; silence below -50 dB trimmed; one-shots cut to the asked length with a 20 ms fade-out; loops crossfaded (equal power); peak set to -1 dBFS. Opus 64 kb/s, AAC 96 kb/s.
- Music: stereo 48 kHz; always instrumental (`instrumental` added to the tags, lyrics `[Instrumental]`); loops cut to whole bars of the bpm and crossfaded over up to 2 s; level set to -16 LUFS; limited where peaks go above -1 dBTP. Opus 96 kb/s, AAC 128 kb/s.
- Every encoded file is measured again. If the encoder pushed the true peak above -1 dBTP, the level is lowered and the file encoded again. This is why some loud tracks land a little under -16 LUFS (forge-theme v002: -17.2).

## Files to listen to

All under [data/forge/library](../data/forge/library), or in the web page's Library tab.

| Asset | Length | Loudness | True peak | Size webm / m4a / flac | Time |
|---|---|---|---|---|---|
| sounds/wrench-hit v001, v002 | 0.40, 0.44 s | too short to measure | -0.7 | 4 / 6 / 49 KB | 1.1 s (first job: 26 s, model load) |
| sounds/stagger v001, v002 | 0.90, 0.95 s | -17.4, -19.1 LUFS | -0.4, -1.2 | 8 / 12 / 66 KB | 0.8–1.3 s |
| sounds/anvil-strike v001, v002 | 1.5 s | -22.8, -24.9 | -1.0, -0.7 | 10 / 19 / 68 KB | 0.8–1.3 s |
| sounds/steam-hiss v001, v002, v003 | 1.5 s | -15.1, -16.5, -17.9 | -1.1, **+0.2**, -1.0 | 10 / 19 / 100 KB | 0.8–1.3 s |
| sounds/engine-idle v001, v002 (loop) | 4.0 s | -15.8, -14.5 | -0.7 | 31 / 49 / 293 KB | 1.0–1.5 s |
| music/forge-theme v001, v002 (loop, 75 bpm, D minor) | 89.6 s (28 bars) | -16.0, -17.2 | **0.0**, -1.2 | 1.3 MB / 1.5 MB / 6.9 MB | 100 s (first music job, model load) |
| music/battle-theme v001 (loop, 120 bpm, E minor) | 90 s | -16.0 | -3.4 | 1.1 / 1.5 / 13 MB | 21 s |
| music/garage-calm v001 (85 bpm) | 60 s | -16.0 | -3.0 | 0.8 / 1.0 / 4.4 MB | 33 s |
| music/dark-road v001 (100 bpm) | 60 s | -16.0 | -2.8 | 0.9 / 1.0 / 4.7 MB | 32 s |
| music/boss-fight v001 (140 bpm) | 83.3 s | -16.0 | -3.6 | 1.0 / 1.4 / 11 MB | 36 s |
| music/long-test v001 (70 bpm) | 240 s | -16.0 | -1.5 | 3.3 / 3.8 / 15.6 MB | 78 s |

Values in **bold** come from the first run, before encoded files were re-checked. steam-hiss v003 and forge-theme v002 are the same seeds after that fix. The loudness numbers for sound effects are not adjusted on purpose: effects are set by peak, and the game mixes them.

Opus is about 1/7 of FLAC for effects and about 1/5–1/10 for music.

## Measurements

- Card memory peak: sound 2.9 GB; music 11.7 GB during the 240 s track (10.6 GB for 60–90 s). 240 s fits, but with little room: keep 240 s as the limit.
- Same seed, same audio: forge-theme v001 and v002, and steam-hiss v002 and v003, decode to identical samples. The FLAC files differ only in metadata (ComfyUI stores the job id there).
- Tests: 31 pass (`make svc-test`), including loop seams, limiter alignment, -16 LUFS, the -1 dBTP ceiling after encoding, and both tools end to end against a fake ComfyUI.

## Things to know

- One-shots come out shorter than asked when the sound dies away by itself (wrench-hit: asked 0.8 s, got 0.4 s). The length is a maximum.
- ACE-Step ended boss-fight early (83.3 s of 90 s). The record says so in `audio.note`.
- boss-fight and long-test have a quiet first part (about 15% of the track); battle-theme and forge-theme are even from the start.

## Waiting on the owner

- Listen to the five effects and the two loops (play `loop-test.webm` for the joins).
- Singing check: forge-theme, battle-theme, garage-calm, dark-road, boss-fight and long-test (six tracks). Say if any has a voice or words.
- Approve or reject in the web page. Claude must not approve audio: it cannot hear it.
