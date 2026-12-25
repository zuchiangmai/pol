# Agent cloud VM (`pol-agent-base` / `pol-agent-base-preview`)

The city host runs Pi Durable. Ordinary chat and authorized host commands can run without launching a computer. A file, shell or material-processing operation can request an exe.dev computer running `/usr/local/bin/pi-env`. Personal assistants, projects and group conversations under the same verified city and owner use one computer. Public jobs and delegated passes use separate computers. Personal editorial jobs use task directories on the owner’s computer. The guest runs their commands and Pi Env daemon through `pol-offline` with a private network namespace and only the selected task directory mounted at `/workspace`. A workspace path organizes files within an owner’s computer. It does not isolate mutually untrusted processes.

The host protects management tokens, signing keys and model credentials. It keeps a recoverable workspace checkpoint when a lease ends. When merging a legacy workspace, inspect the recovered files and conflict manifest before resolving competing versions. Back up the entire host data root before rollout.

The backend clones computers from the environment's configured base image (`exeBaseVm` in `packages/svc-demos/src/rpc/demos.ts`).

| Environment | Site | Base VM (`exeBaseVm`) | Refresh trigger |
|---|---|---|---|
| Preview | `https://polis.exe.xyz` | `pol-agent-base-preview` (`deploy/polis.exe.xyz/layer.json`) | Automatic on `main` CI success via `.github/workflows/refresh-agent-vm.yml` (`--auto --if-changed`, `preview` environment) or manual dispatch (`target=preview\|both`) |
| Production | `https://zuchiangmai.com` | `pol-agent-base` (default in `packages/svc-demos/src/rpc/demos.ts`) | Automatic on `main` CI success via `.github/workflows/refresh-agent-vm.yml` (`--auto --if-changed`) after `pol-agent-base-preview` succeeds as a canary (`agent-vm-production` environment, `main`-only, no approval gate), or manual dispatch (`target=production\|both`) |

## What the base VM holds

| Area | Contents |
|---|---|
| Execution daemon | `/usr/local/bin/pi-env` (`@earendil-works/pi-env` prebuilt Rust daemon), Node 22 |
| Pol CLI & MCP | `pol` built from the applying checkout with `scripts/pack-cli.ts` (`pol mcp --compact` exposes `pol.apps`, `pol.describe`, `pol.call`) |
| Media & deck CLI | `/usr/local/bin/pol-media-prep` (`bin/pol-media-prep`): deterministic JSON subcommands `deck`, `audio`, and `align` |
| Python | venv `/opt/pol-agent/py`, run as `pol-py`: python-pptx, PyMuPDF, python-docx, openpyxl, xlrd, pypdf, reportlab, markdown, Pillow, pillow-heif, NumPy, pandas, tabulate, Matplotlib, seaborn, Beautiful Soup, lxml, PyYAML, requests |
| Documents | LibreOffice Impress, Writer, and Calc (headless `soffice`), poppler (`pdftoppm`, `pdftotext`), `qpdf`, pandoc |
| Images and media | `rsvg-convert`, ImageMagick, `heif-convert` (`libheif-examples`), `ffmpeg`, `ffprobe` |
| Fonts | Noto Sans, Noto Sans CJK, Noto Color Emoji |
| Site previews | Playwright and its matching Chromium headless shell under `/opt/pol-agent/node_modules` |
| Search and data | ripgrep, fd, jq, sqlite3, zstd, zip, unzip |
| Skills | `/opt/pol-agent/skills/*`, staged by `pack-skills.mjs`. The Agent reads matching guides on demand with `bash`. |

## Built-in `pol-media-prep` CLI

`pol-media-prep` automatically executes under `/opt/pol-agent/py/bin/python` when present on the VM (falling back to `python3` locally) and emits deterministic JSON to stdout (non-zero exit with `{ "ok": false, "error": ... }` on failure):

- `pol-media-prep deck <input.pptx|input.pdf> --out <dir> [--dpi 150]` — converts `.pptx` via headless `soffice` with an isolated temporary `-env:UserInstallation=file://...` profile, renders `slide-001.png..slide-NNN.png` via PyMuPDF (or `pdftoppm`), and extracts per-slide `title`, `bullets`, `text`, `notes`, `imagePath`, `width`, and `height` into `<dir>/deck-manifest.json`.
- `pol-media-prep audio <input-media-or-captions> --out <dir> [--chunk-sec 600]` — normalizes `.srt`, `.vtt`, JSON, or bracketed transcripts into `<dir>/transcript-cues.json`, or probes audio/video streams with `ffprobe` and splits recordings into mono 16 kHz `.m4a`/`.mp3` chunks in `<dir>/audio-manifest.json` ready for `pol_transcribe_audio`.
- `pol-media-prep align --deck <deck-manifest.json> --transcript <transcript-cues.json> [--flips <flips.json>] --out <aligned.json>` — aligns every cue to slides using explicit `arc/flip` timestamps or monotonic lexical + time-window dynamic programming, writing slide-grouped sections and a 100% cue coverage audit.

## On-demand creator & city skills (`skills/*/SKILL.md`)

| Skill | Purpose |
|---|---|
| `recording-materials` | Audio/video, deck, and ZuTalk/SRT/VTT intake (`pol-media-prep audio`/`deck`, `pol_transcribe_audio`, `archive.recordings`/`exportTranscript`) with filler cleanup and timestamp preservation |
| `careful-translation` | Zero-omission translation across Pol's 14 target languages with upfront glossary/tone lock, batched translation, 1:1 block and figure parity audit, and Sepia prose polish |
| `event-recap` | On-demand `Replay` slide pairing (`archive.createReplay`) and standalone `Recap` authoring (`workKind: "recap"`, speaker-only byline, `contributor` metadata) |
| `writing` | Voice-calibrated `Recap` and standalone `Article` authoring and `Selected-draft.md` revision workflow |
| `editorial-review` | Non-destructive Press review returning cited findings without modifying the source draft |
| `post-distribution` | Pending-review `post_article` draft delivery (`pol_deliver_draft`), receipt verification, and `X Article`-only `Recap` routing |
| `archive-reading` | Public Archive discovery (`events.list`, `archive.materials`, `archive.index`) and version-pinned `archive.readRange` citation reads |
| `press` | Route `Recap` (verified speakers) and `Article` (authors) writing through Press, with editorial work in contributor metadata, packed directly from `.agents/skills/press` and delivered via `pol_deliver_draft` (`post_article`) |
| `garden-creator-site` | Personal sites and revisions of `Selected-Garden.html`, delivered as unpublished `report` drafts with the complete site files |
| `post-and-zupost` | Sync articles, threads, and staged media to Pol `Post`, coordinate direct API channels or `ZuPost` browser-extension draft filling (`zupost-city-bridge`), and verify `post/note` publication receipts |
| `archive-curator` | Deduplicate and tag event transcripts, decks, photos, and links into Archive collections via `pol mcp --compact` and `archive_batch` deliverables |
| `community-clerk` | Grounded operational briefings, weekly digests, and bulletin notices via `pol mcp --compact`, `pol_search_records`, and `pol_deliver_draft` |

The Garden kit reuses the repository’s `.agents/skills/garden-creator-site/` scripts and preview with a standalone build of the same renderer as Garden Studio. The packed files count toward the VM content digest. The full provision installs Chromium for offline reviews. Refresh the base VM before starting a new task to pick up the new kit. Existing VM clones keep their previous tools until replaced. Before enabling personal editorial work on an older computer, save and verify the workspace checkpoint, wait for all leases to end and refresh the computer from the verified image. If `pol-offline` or user namespaces are unavailable, processing fails without retrying on the network.

Run `node /opt/pol-agent/skills/garden-creator-site/capture.mjs site/dist screens` from the workspace to inspect `screens/desktop.jpg` and `screens/mobile.jpg`. Each viewport renders the supplied files in a fresh offline context inside a sandboxed frame, using Garden Studio’s HTML transformation and asset embedding. No local server is needed. The command rejects broken images, script errors, blank pages and horizontal overflow. For local development, set `PLAYWRIGHT_MODULE` to an installed Playwright module and `CHROME_PATH` to a compatible browser executable.

## Changing it

### Automatic CI refresh

Add scoped `EXE_TOKEN` secrets to GitHub Environments `preview` and `agent-vm-production` (both restricted to `main` with no required reviewers; site deploys stay isolated in the approval-gated `production` environment):

- **Preview-then-production canary (`pol-agent-base-preview` -> `pol-agent-base`)**: `.github/workflows/refresh-agent-vm.yml` runs after `CI` succeeds on `main`. When a commit touches `deploy/agent-vm/`, `.agents/skills/press/`, the scripts or assets under `.agents/skills/garden-creator-site/`, `apps/cli/`, `market/`, `packages/{zu,contract,app-kit,device}/`, `scripts/pack-cli.ts`, or `package-lock.json`, it targets `both`:
  1. `refresh_preview` runs `deploy/agent-vm/apply.sh --auto --if-changed pol-agent-base-preview` in the `preview` environment.
  2. Once `refresh_preview` succeeds, `refresh_production` runs `deploy/agent-vm/apply.sh --auto --if-changed pol-agent-base` in the dedicated `agent-vm-production` environment. If `EXE_TOKEN` is not yet configured in `agent-vm-production`, automatic runs skip cleanly with a setup summary; manual `workflow_dispatch` supports `preview`, `production`, or `both` and fails if the target token is missing.
- **Scoped production base VM token**: mint a dedicated key and store it as `EXE_TOKEN` in `agent-vm-production`. `pol-agent-base` carries the `pol-sbx` tag, so `--tag` must be `pol-sbx`. `ssh pol-agent-base` limits shell access to that VM. Mint it with an exe.dev key that lists the VM in `ls`; a key scoped to another tag cannot see it:
  ```sh
  ssh exe.dev 'ssh-key generate-api-key --label=pol-agent-base-ci --tag=pol-sbx --cmds="ls,resume,pause,egress,ssh pol-agent-base" --exp=365d'
  ```
- **Decoupled from production site deploys**: `.github/workflows/deploy-production.yml` deploys `zuchiangmai.com` under the approval-gated `production` environment without touching `pol-agent-base`, and publishing a `v0.3.x` GitHub Release triggers `.github/workflows/release-cli.yml` only.
- **Automatic `full` vs `cli` detection (`--auto --if-changed`)**: `provision.sh` writes `/opt/pol-agent/provision.sha256` (SHA-256 of `provision.sh`) on successful `full` builds and `/opt/pol-agent/content.sha256` (SHA-256 across `provision.sh`, `bin/`, `skills/`, and staged CLI files) on all builds. With `--auto`, `apply.sh` automatically runs a `full` rebuild whenever `provision.sha256` is missing or differs from `provision.sh`, falls back to a fast `cli`-only refresh when only CLI/tools/skills changed, and checks the installed bundle, versions and offline MCP output before skipping an unchanged VM.

### Manual refresh

1. Check out the Pol revision you want `pi` to use. Install the repository dependencies with `npm ci`.
2. Back up the VM: `cp <vm-name> <vm-name>-bak-YYYYMMDD` (exe.dev), then `pause` the copy.
3. With `EXE_TOKEN` set for the agent account, run `deploy/agent-vm/apply.sh --auto --if-changed [vm-name]` (or `--cli-only` / no flags to force `cli` or `full`) on `pol-agent-base-preview` or `pol-agent-base`. `apply.sh` uploads the bundle through `@exedev/sdk` `upload()` (`deploy/agent-vm/upload-bundle.mjs`, staying within exe.dev's 64 KB `/exec` request limit), retries `422 host is busy` responses automatically, verifies SHA-256 on the VM before installation, opens egress to `all` only during a `full` provision, and restores egress policy and pause state on exit.

`provision.sh` installs the local CLI tarball with npm, installs `/usr/local/bin/pol-media-prep`, `/usr/local/bin/pol-mcp-read` and `/usr/local/bin/pi-env` (`chmod 755`), atomically swaps `/opt/pol-agent/skills`, checks binaries, Python modules, `pol-media-prep --help`, `pi-env --version`, fonts, and every packaged `SKILL.md` file. It builds a disposable Garden homepage, verifies desktop and mobile captures, then runs `pol --list --json`, `pol poap --schema`, and `pol poap list --local --json` with a disposable home directory. It verifies the installed entry point and chunks against the tarball and checks `pol-mcp-read --check` against the packaged version. That probe reads the permitted apps, the Events list schema and an offline event list without a user identity or city data.

The model tools `pol_apps`, `pol_describe` and `pol_call` use `pol-mcp-read` in the job VM. It checks the CLI version on each request and keeps one compact MCP process behind a private Unix socket for up to two idle minutes. A change to the CLI, city or grant list replaces the process. Discovery intersects installed market apps with the grant list. The CLI receives a temporary device directory and a read-only scope, with no owner identity or signing keys.

Older job VMs can predate the helper. If the program is absent but the CLI and Python are present, the host sends the same helper source for temporary execution inside that VM. This leaves the VM installation and workspace intact. An installed helper failure, a broken CLI or a denied command never triggers a retry through a different tool. Commands introduced by a newer CLI require a refreshed VM.

For public reads the VM environment inherits `POL_CITY` when the job permits online record access. The CLI returns `sync.settled=false` on incomplete synchronization. Offline jobs use `POL_LOCAL=1`. Keep owner credentials on the device and use `propose_actions` for device commands.

Host city tools run inside the durable harness (`packages/svc-demos/src/kernel/pi-extensions.ts`) alongside the remote `ExecutionEnv` (`packages/svc-demos/src/computer/pi-env.ts`).
