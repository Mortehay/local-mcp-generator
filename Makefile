# Forge Assets: day-to-day commands. Run `make` to list them.
SHELL := /bin/bash
.DEFAULT_GOAL := help

# The container writes files into data/ as you, not root.
export UID := $(shell id -u)
export GID := $(shell id -g)

COMPOSE := docker compose
GROUPS ?=
DATA_DIRS := data/comfyui/models data/comfyui/output data/comfyui/input data/comfyui/user data/comfyui/temp

.PHONY: help dirs models models-image models-music models-sfx models-rmbg \
        comfy-build comfy-up comfy-down comfy-stop comfy-start comfy-restart \
        comfy-logs comfy-ps comfy-check comfy-shell comfy-versions

help: ## List commands
	@awk 'BEGIN{FS=":.*## "} /^[a-z-]+:.*## /{printf "  make %-16s %s\n",$$1,$$2}' $(MAKEFILE_LIST)

dirs: ## Create data/ folders as you (Docker would create them as root)
	@if [ -e data ] && [ -n "$$(find data -not -user $(UID) -print -quit)" ]; then \
	  echo "Part of data/ is not owned by you. Fix it once with:"; \
	  echo "  sudo chown -R $(UID):$(GID) data"; exit 1; fi
	@mkdir -p $(DATA_DIRS)

## --- Models ---
models: dirs ## Download and verify all models (or: make models GROUPS="image music")
	scripts/fetch-models.sh $(GROUPS)
models-image: dirs ## FLUX.2 klein 4B, its encoder and VAE (12.45 GB)
	scripts/fetch-models.sh image
models-music: dirs ## ACE-Step 1.5 turbo (10.03 GB)
	scripts/fetch-models.sh music
models-sfx: dirs ## Stable Audio 3 small-sfx, after accepting its terms (3.46 GB)
	scripts/fetch-models.sh sfx
models-rmbg: dirs ## BiRefNet, copied from this computer
	scripts/fetch-models.sh rmbg

## --- ComfyUI ---
comfy-build: ## Build the ComfyUI image
	$(COMPOSE) build comfyui
comfy-up: dirs ## Start ComfyUI in the background (builds first if needed)
	$(COMPOSE) up -d comfyui
comfy-down: ## Stop and remove the ComfyUI container (models and output stay)
	$(COMPOSE) down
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
