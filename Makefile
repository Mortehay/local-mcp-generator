# Forge Assets: day-to-day commands. Run `make` to list them.
SHELL := /bin/bash
.DEFAULT_GOAL := help

# The container writes files into data/ as you, not root.
export UID := $(shell id -u)
export GID := $(shell id -g)

COMPOSE := docker compose
GROUPS ?=
DATA_DIRS := data/postgres data/comfyui/models data/comfyui/output data/comfyui/input data/comfyui/user data/comfyui/temp data/forge data/llm/models data/comfyui/models/tts
# Runs pnpm, tests and type checks in a Node container; nothing is installed on the host.
TEST_PG := forge-test-postgres
DEV := docker run --rm -u $(UID):$(GID) -e HOME=/tmp -v $(CURDIR):/repo -w /repo/service forge-assets/node-dev

.PHONY: help dirs models models-image models-music models-sfx models-rmbg models-turn models-animate models-3d models-voice \
        comfy-build comfy-up comfy-down comfy-stop comfy-start comfy-restart \
        comfy-logs comfy-ps comfy-check comfy-shell comfy-versions \
        token forge-build forge-up forge-stop forge-restart forge-logs forge-url firewall-help \
        llm-logs llm-restart llm-status tts-build tts-up tts-stop tts-logs tts-status cam-up cam-down cam-logs \
        firewall-allow firewall-remove firewall-status firewall-install firewall-uninstall firewall-log mcp-command concepts-backup concepts-restore \
        dev-image svc-install svc-test svc-typecheck

help: ## List commands
	@awk 'BEGIN{FS=":.*## "} /^[a-z-]+:.*## /{printf "  make %-16s %s\n",$$1,$$2}' $(MAKEFILE_LIST)

dirs: ## Create data/ folders as you (Docker would create them as root)
	@if [ -e data ] && [ -n "$$(find data -not -user $(UID) -print -quit)" ]; then \
	  echo "Part of data/ is not owned by you. Fix it once with:"; \
	  echo "  sudo chown -R $(UID):$(GID) data"; exit 1; fi
	@mkdir -p $(DATA_DIRS)

## --- Models ---
models: dirs ## Download and verify all models except those for sprites, 3D and speech (or: make models GROUPS="image music")
	scripts/fetch-models.sh $(GROUPS)
models-image: dirs ## FLUX.2 klein 4B, its encoder and VAE (12.45 GB)
	scripts/fetch-models.sh image
models-music: dirs ## ACE-Step 1.5 turbo (10.03 GB)
	scripts/fetch-models.sh music
models-sfx: dirs ## Stable Audio 3 small-sfx, after accepting its terms (3.46 GB)
	scripts/fetch-models.sh sfx
models-rmbg: dirs ## BiRefNet, copied from this computer
	scripts/fetch-models.sh rmbg
models-turn: dirs ## Qwen-Image-Edit 2511 and its add-ons, to turn a character (31.3 GB, for sprites)
	scripts/fetch-models.sh turn
models-animate: dirs ## Wan 2.2 14B image-to-video and its 4-step add-ons, to animate a character (38 GB, for sprites)
	scripts/fetch-models.sh animate
models-3d: dirs ## TRELLIS.2 and Pixal3D, to turn a picture into a 3D model (16 GB)
	scripts/fetch-models.sh 3d
models-voice: dirs ## Qwen3-TTS VoiceDesign and Base, to speak text in a voice you describe (8.4 GB)
	scripts/fetch-models.sh voice

## --- ComfyUI ---
comfy-build: ## Build the ComfyUI image
	$(COMPOSE) build comfyui
comfy-up: dirs ## Start ComfyUI in the background (builds first if needed)
	$(COMPOSE) up -d comfyui
comfy-down: ## Stop and remove the ComfyUI container (models and output stay)
	$(COMPOSE) down comfyui
comfy-stop: ## Stop ComfyUI
	$(COMPOSE) stop comfyui
comfy-start: dirs ## Start a stopped ComfyUI
	$(COMPOSE) start comfyui
comfy-restart: dirs ## Restart ComfyUI (frees all video memory)
	$(COMPOSE) restart comfyui
comfy-logs: ## Follow ComfyUI's log (Ctrl+C to leave)
	$(COMPOSE) logs -f comfyui
comfy-ps: ## Show container state and health
	$(COMPOSE) ps
comfy-check: ## Check ComfyUI answers, sees the card and is local-only
	scripts/check-comfyui.sh
comfy-shell: ## Open a shell inside the ComfyUI container
	$(COMPOSE) exec comfyui bash
comfy-versions: ## Print the ComfyUI commit and PyTorch build inside the image
	$(COMPOSE) exec comfyui sh -c 'echo "ComfyUI $$(cat .forge-commit)"; grep -E "^torch(vision|audio)?==" .forge-pip-freeze.txt'

## --- Forge Assets service ---
token: ## Add FORGE_TOKEN, POSTGRES_PASSWORD and FORGE_HOST to .env if missing (secrets are never printed)
	scripts/make-token.sh
forge-build: ## Build the service image
	$(COMPOSE) build forge
forge-up: dirs ## Start the service (and ComfyUI and Postgres) in the background
	@grep -qE '^FORGE_TOKEN=.{43,}' .env || { echo "No FORGE_TOKEN in .env. Run: make token"; exit 1; }
	@grep -qE '^POSTGRES_PASSWORD=.{32,}' .env || { echo "No POSTGRES_PASSWORD in .env. Run: make token"; exit 1; }
	$(COMPOSE) up -d forge
forge-stop: ## Stop the service (ComfyUI keeps running)
	$(COMPOSE) stop forge
forge-restart: dirs forge-build ## Rebuild the service and start it fresh (picks up code and .env changes)
	$(COMPOSE) up -d --force-recreate --no-deps forge
forge-logs: ## Follow the service log (Ctrl+C to leave)
	$(COMPOSE) logs -f forge
llm-logs: ## Follow the text-model server's log (Ctrl+C to leave)
	$(COMPOSE) logs -f llm
llm-restart: ## Restart the text-model server (unloads its model)
	$(COMPOSE) restart llm
tts-build: ## Build the speech server's image
	$(COMPOSE) build tts
tts-up: dirs ## Start the speech server (after make models-voice)
	$(COMPOSE) up -d tts
tts-stop: ## Stop the speech server
	$(COMPOSE) stop tts
tts-logs: ## Follow the speech server's log (Ctrl+C to leave)
	$(COMPOSE) logs -f tts
tts-status: ## Show whether the speech server runs and which model it holds
	@curl -sf http://127.0.0.1:8092/health || echo "not running: make tts-up"; echo
llm-status: ## Show which text models the server knows and which one is loaded
	@curl -fsS http://127.0.0.1:8090/models | python3 -I -c 'import json,sys; [print(m["id"].ljust(8), m["status"]["value"]) for m in json.load(sys.stdin)["data"]]' || echo "The text-model server is not answering on 127.0.0.1:8090. Start it with make forge-up."
cam-up: ## Start a fake camera: a test pattern over RTSP and HLS, for this computer and the .env receivers (CAM_SIZE=640x480 CAM_FPS=15 CAM_READERS=192.168.0.50 to change it)
	@r="$(CAM_READERS)"; [ -n "$$r" ] || r=$$(grep -E '^(MCP|WEB)_RECEIVERS=|^FORGE_HOST=' .env | cut -d= -f2 | tr ',' ' '); \
	r=$$(python3 -I scripts/cam-readers.py $$r); \
	h=$$(grep -E '^FORGE_HOST=' .env | cut -d= -f2); \
	CAM_READERS=$$r CAM_SIZE=$(or $(CAM_SIZE),1280x720) CAM_FPS=$(or $(CAM_FPS),30) $(COMPOSE) --profile cam up -d --force-recreate cam && \
	echo "Viewers allowed: $$r" && \
	echo "RTSP: rtsp://$$h:8554/test" && echo "HLS:  http://$$h:8888/test/index.m3u8 (or open http://$$h:8888/test in a browser)" && \
	echo "If another computer can't connect: with the firewall on, open the fake camera in the web page's Admin tab, Firewall section."
cam-down: ## Stop and remove the fake camera
	$(COMPOSE) --profile cam rm -sf cam
cam-logs: ## Follow the fake camera's log (Ctrl+C to leave)
	$(COMPOSE) --profile cam logs -f cam
forge-url: ## Print the web page and MCP addresses
	@h=$$(grep -E '^FORGE_HOST=' .env | cut -d= -f2); p=$$(grep -E '^FORGE_PORT=' .env | cut -d= -f2); p=$${p:-8765}; \
	echo "Web page: http://$$h:$$p/ui/"; echo "MCP:      http://$$h:$$p/mcp"
firewall-help: ## Print the ufw commands that open the port to the .env lists (the Admin tab shows them for its own entries)
	@p=$$(grep -E '^FORGE_PORT=' .env | cut -d= -f2); p=$${p:-8765}; \
	for ip in $$(grep -E '^(MCP|WEB)_RECEIVERS=' .env | cut -d= -f2 | tr ',' ' '); do \
	  echo "sudo ufw allow from $$ip to any port $$p proto tcp comment 'forge-assets'"; done
firewall-allow: ## Open the service port to one computer: make firewall-allow IP=192.168.0.247 (asks for sudo)
	@[ ! -f /etc/forge-firewall/config.json ] || { echo "The Admin tab manages the firewall now (make firewall-install). Open the port there, in the Firewall section."; exit 1; }
	@[ -n "$(IP)" ] || { echo "Say which computer: make firewall-allow IP=192.168.0.247"; exit 1; }
	@python3 -I -c 'import ipaddress,sys; a=ipaddress.ip_address(sys.argv[1]); sys.exit(0 if a.is_private and not a.is_loopback else "IP must be a home-network address")' "$(IP)"
	@grep -qE '^(MCP|WEB)_RECEIVERS=(.*,)?$(IP)(,.*)?$$' .env || grep -qF '"$(IP)"' data/forge/access.json 2>/dev/null || echo "Note: $(IP) is not allowed by the service yet, so it will still be refused. Add it in the web page's Admin tab."
	@p=$$(grep -E '^FORGE_PORT=' .env | cut -d= -f2); p=$${p:-8765}; \
	sudo ufw allow from "$(IP)" to any port "$$p" proto tcp comment 'forge-assets' && \
	sudo ufw status | grep -E "$$p|Status"
firewall-remove: ## Close the service port for one computer: make firewall-remove IP=192.168.0.247 (asks for sudo)
	@[ -n "$(IP)" ] || { echo "Say which computer: make firewall-remove IP=192.168.0.247"; exit 1; }
	@p=$$(grep -E '^FORGE_PORT=' .env | cut -d= -f2); p=$${p:-8765}; \
	sudo ufw delete allow from "$(IP)" to any port "$$p" proto tcp
firewall-status: ## Show the firewall rules for the service port (asks for sudo)
	@p=$$(grep -E '^FORGE_PORT=' .env | cut -d= -f2); p=$${p:-8765}; \
	sudo ufw status | grep -E "$$p|Status"
firewall-install: dirs ## Let the Admin tab's Firewall section change ufw: installs a small root helper once (asks for sudo)
	sudo scripts/firewall-install.sh
firewall-uninstall: ## Remove that helper; ufw keeps its current rules (asks for sudo)
	sudo systemctl disable --now forge-firewall.path || true
	sudo rm -f /etc/systemd/system/forge-firewall.path /etc/systemd/system/forge-firewall.service
	sudo rm -rf /usr/local/lib/forge-firewall /etc/forge-firewall
	sudo systemctl daemon-reload
firewall-log: ## Show what the firewall helper did last
	@cat data/forge/firewall-status.json 2>/dev/null || echo "The helper hasn't run. Install it with make firewall-install."
	@journalctl -u forge-firewall.service -n 20 --no-pager 2>/dev/null || true
mcp-command: ## Print the `claude mcp add` command for another computer (shows the token on screen)
	@h=$$(grep -E '^FORGE_HOST=' .env | cut -d= -f2); p=$$(grep -E '^FORGE_PORT=' .env | cut -d= -f2); p=$${p:-8765}; \
	t=$$(grep -E '^FORGE_TOKEN=' .env | cut -d= -f2); [ -n "$$t" ] || { echo "No FORGE_TOKEN in .env. Run: make token"; exit 1; }; \
	echo "Run this on the other computer. It contains the token: don't paste it into chats, tickets or screenshots."; echo; \
	echo "claude mcp add --transport http forge-assets http://$$h:$$p/mcp --header \"Authorization: Bearer $$t\""

concepts-backup: ## Save your concepts to data/forge/concepts.sql
	@$(COMPOSE) exec -T postgres pg_dump -U forge -d forge_jobs -n forge --clean --if-exists > data/forge/concepts.sql.tmp && mv data/forge/concepts.sql.tmp data/forge/concepts.sql && echo "Saved to data/forge/concepts.sql"
concepts-restore: ## Replace the concepts with those in data/forge/concepts.sql, then run make forge-restart
	@[ -s data/forge/concepts.sql ] || { echo "No data/forge/concepts.sql. Run make concepts-backup first, or copy yours there."; exit 1; }
	@$(COMPOSE) exec -T postgres psql -q -v ON_ERROR_STOP=1 --single-transaction -U forge -d forge_jobs < data/forge/concepts.sql && echo "Restored. Now run: make forge-restart"

## --- Development ---
dev-image: ## Build the Node container used for development
	docker build -q --target dev -t forge-assets/node-dev service >/dev/null
svc-install: dev-image ## Install the service's packages (pnpm, in a container)
	$(DEV) pnpm install --frozen-lockfile
svc-test: dev-image ## Run the automatic tests against a fake ComfyUI and a throwaway Postgres; ARGS="-t cancel" runs matching tests only
	@docker rm -f $(TEST_PG) >/dev/null 2>&1 || true
	@docker run -d --rm --name $(TEST_PG) --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test postgres:17-alpine >/dev/null
	@until docker exec $(TEST_PG) pg_isready -U test -h 127.0.0.1 >/dev/null 2>&1; do sleep 0.5; done
	@docker run --rm -u $(UID):$(GID) -e HOME=/tmp --network container:$(TEST_PG) -e FORGE_TEST_DATABASE=postgresql://test:test@127.0.0.1:5432 \
	  -v $(CURDIR):/repo -w /repo/service forge-assets/node-dev pnpm test $(ARGS); s=$$?; docker rm -f $(TEST_PG) >/dev/null; exit $$s
svc-typecheck: dev-image ## Type-check the service
	$(DEV) pnpm typecheck
