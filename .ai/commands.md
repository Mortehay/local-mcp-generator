# Commands

Every Docker and shell operation is a `make` target. Run `make` to list them. Nothing is installed on the host: Node, pnpm and ffmpeg run in the `forge-assets/node-dev` container.

## Development

```bash
make svc-install      # pnpm install, in a container
make forge-build forge-up   # rebuild and restart the service
make forge-logs
make llm-status       # which text model is loaded
make llm-logs
```

## Tests

```bash
make svc-test         # vitest against a fake ComfyUI, a fake text-model server and a throwaway Postgres container; no graphics card needed
make svc-test ARGS='-t "admin"'   # only the tests whose name matches
make svc-typecheck
```

## Notes

- Ask the owner first: `make models*` (downloads), `make firewall-*` (sudo, opens ports), anything that changes drivers or system packages.
- `make comfy-restart` frees all video memory but interrupts any running job.
- Never print `FORGE_TOKEN`. `make mcp-command` shows it on screen on purpose; don't run it in a shared log.
- Never touch `/home/markunn/ssd512/Projects/llama-cpp-only-cpu`. The text models in `data/llm/models/` are copies of its files; never link to or change the originals.
- The big lore model needs about 19 GB of RAM while loaded. Only one text model is loaded at a time (`--models-max 1`).

## Lending the graphics card

Another service on this computer can borrow the card through the normal job queue ([service/src/lease.ts](../service/src/lease.ts)). [local-vision-service](../../local-vision-service/README.md) uses it. All calls need the usual token.

1. `POST /api/leases` with `{"name", "expectSeconds", "maxMinutes"}` adds a job of type `vision`. When its step says the borrower is using the card, the image models are unloaded and the card is free.
2. `POST /api/leases/:id/beat` every few seconds. After 60 seconds of silence (`FORGE_LEASE_SILENCE_MS`), or at `maxMinutes`, the queue moves on without the borrower.
3. `POST /api/leases/:id/release` gives it back.
