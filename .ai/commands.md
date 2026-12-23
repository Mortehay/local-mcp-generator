# Commands

Every Docker and shell operation is a `make` target. Run `make` to list them. Nothing is installed on the host: Node, pnpm and ffmpeg run in the `forge-assets/node-dev` container.

## Development

```bash
make svc-install      # pnpm install, in a container
make forge-build forge-up   # rebuild and restart the service
make forge-logs
```

## Tests

```bash
make svc-test         # vitest against a fake ComfyUI and a throwaway Postgres container; no graphics card needed
make svc-test ARGS='-t "admin"'   # only the tests whose name matches
make svc-typecheck
```

## Notes

- Ask the owner first: `make models*` (downloads), `make firewall-*` (sudo, opens ports), anything that changes drivers or system packages.
- `make comfy-restart` frees all video memory but interrupts any running job.
- Never print `FORGE_TOKEN`. `make mcp-command` shows it on screen on purpose; don't run it in a shared log.
- Never touch `/home/markunn/ssd512/Projects/llama-cpp-only-cpu`.
