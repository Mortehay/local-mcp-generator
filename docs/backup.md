# Backing up Forge Assets

## What to back up

| What | Where | Size now | How to get it back without a backup |
|---|---|---|---|
| **The asset library** | `data/forge/library/` | about 0.4 GB | You can't. Same request and seed gives the same file, but only with the same models and ComfyUI version, and your review decisions are lost. **Back this up.** |
| **The sprites** | `data/forge/sprites/` | about 15 MB per animation | You can't get the same approvals and frames back. **Back this up** with the library. |
| **The lore** | `data/forge/lore/` | tiny | You can't: it's your writing and the lore model's. **Back this up** with the library. Its `history/` folder keeps older texts. |
| **`.env`** | project root | tiny | Partly. `make token` makes a new token, and then your other computers need the new one. The Hugging Face token has to be copied again from your account. |
| **Your concepts** | in `data/postgres/`; `make concepts-backup` copies them to `data/forge/concepts.sql` | tiny | The presets come back by themselves. Your own concepts and changed presets don't: **back this up**. See [concepts.md](concepts.md). |
| The code, workflows and concept presets | the git repository | small | From git. Commit your changes, and push the repo to a private remote if you want a copy off this computer. |
| Job history | `data/forge/jobs/` | tiny | Only history. Safe to skip. |
| Usage log | `data/forge/usage.jsonl` | tiny | Only the Usage tab's figures. Safe to skip. |
| Admin tab entries | `data/forge/access.json` | tiny | Add the computers again in the Admin tab. Worth backing up with `.env`. |
| The queue database | `data/postgres/` | small | Not needed, apart from your concepts, above. Without it, jobs that were waiting or running are marked failed with a plain message; finished assets are unaffected. If you restore it, restore `.env` with it: the database only opens with the `POSTGRES_PASSWORD` it was created with. |
| The models | `data/comfyui/models/` | about 26 GB | `make models`. It downloads the same files and checks each one's SHA-256. Stable Audio and T5Gemma need your Hugging Face account to have accepted their terms. |
| The text models | `data/llm/models/` | 22.7 GB | Copy the two `.gguf` files from another copy, or download them from Unsloth's Hugging Face pages: Qwen3-VL-8B-Instruct-GGUF (Q4_K_M) and Qwen3.6-35B-A3B-GGUF (UD-IQ4_XS). The file names must match [config/llm-models.ini](../config/llm-models.ini). |
| ComfyUI's own output and temp files | `data/comfyui/output/`, `temp/`, `input/` | small | Not needed. The service copies everything it keeps into the library. |

`.env` holds secrets. Keep its backup somewhere private, like an encrypted drive or a password manager, not a shared folder or a cloud drive in plain text.

## How to back up

Library files are written only once, so a copy is safe while the service runs. A version still being written may be missing, or caught half-written. Run the backup when no job is running (check the History tab or `job_list`), or stop the service first with `make forge-stop`.

**To an external drive**, mounted for example at `/media/backup`:

```bash
make concepts-backup && cp data/forge/concepts.sql /media/backup/forge-assets/
rsync -a --info=progress2 data/forge/library/ /media/backup/forge-assets/library/
rsync -a data/forge/lore/ /media/backup/forge-assets/lore/
rsync -a data/forge/sprites/ /media/backup/forge-assets/sprites/
cp .env /media/backup/forge-assets/env.backup     # only if the drive is private
```

`rsync -a` copies only what's new on later runs. It never deletes a file in the backup, so an asset deleted here by mistake survives there.

**As one archive**:

```bash
make concepts-backup
tar -czf ~/forge-library-$(date +%F).tar.gz -C data/forge library lore sprites concepts.sql
```

Including the models is optional. They take 26 GB, but save a download when Hugging Face or a model page goes away:

```bash
rsync -a --info=progress2 data/comfyui/models/ /media/backup/forge-assets/models/
```

## How to restore on a fresh disk

1. Clone the repository and `cd` into it.
2. Put `.env` back in the project root. Or run `make token` for a new token, admin password and database password, then add `HF_TOKEN`, `FORGE_HOST` and `MCP_RECEIVERS` by hand. With a new database password, start with an empty `data/postgres/`.
3. `make dirs`
4. Restore the library, the lore and the sprites:
   ```bash
   rsync -a /media/backup/forge-assets/library/ data/forge/library/
   rsync -a /media/backup/forge-assets/lore/ data/forge/lore/
   rsync -a /media/backup/forge-assets/sprites/ data/forge/sprites/
   ```
5. Restore the models from the backup the same way, or download them with `make models`. Put the two text models in `data/llm/models/`.
6. Build and start: `make comfy-build forge-build forge-up`.
7. Put your concepts back: `cp /media/backup/forge-assets/concepts.sql data/forge/`, then `make concepts-restore forge-restart`.
8. Check: `make comfy-check`, then open the web page (`make forge-url`) and look at the Library tab.
9. If the token changed, run the connect step again on your other computers; see [mcp-connect.md](mcp-connect.md).
10. If the asset computer's address changed, update `FORGE_HOST` in `.env` and the firewall rule; see [mcp-connect.md](mcp-connect.md).

Files restored by `rsync` or `tar` keep your user as their owner. If `make dirs` says part of `data/` isn't yours, fix it once with `sudo chown -R $(id -u):$(id -g) data`.
