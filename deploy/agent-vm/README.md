# Agent cloud VM (`pol-agent-base` / `pol-agent-base-preview`)

The city host runs Pi Durable. Ordinary chat and authorized host commands can run without launching a computer. A file, shell or material-processing operation can request an exe.dev computer running `/usr/local/bin/pi-env`. Personal assistants, projects and group conversations under the same verified city and owner use one computer. Public jobs and delegated passes use separate computers. Personal editorial jobs use task directories on the owner’s computer. The guest runs their commands and Pi Env daemon through `pol-offline` with a private network namespace and only the selected task directory mounted at `/workspace`. A workspace path organizes files within an owner’s computer. It does not isolate mutually untrusted processes.

The host protects management tokens, signing keys and model credentials. It keeps a recoverable workspace checkpoint when a lease ends. When merging a legacy workspace, inspect the recovered files and conflict manifest before resolving competing versions. Back up the entire host data root before rollout.

The backend clones computers from the environment's configured base image (`exeBaseVm` in `packages/svc-city-mcp/src/config.ts`).

| Environment | Site | Base VM (`exeBaseVm`) | Refresh trigger |
|---|---|---|---|
| Preview | `https://polis.exe.xyz` | `pol-agent-base-preview` (`deploy/polis.exe.xyz/layer.json`) | Automatic on `main` CI success via `.github/workflows/refresh-agent-vm.yml` (`--auto --if-changed`, `preview` environment) or manual dispatch (`target=preview\|both`) |
| Production | `https://zuchiangmai.com` | `pol-agent-base` (default in `packages/svc-city-mcp/src/config.ts`) | Automatic on `main` CI success via `.github/workflows/refresh-agent-vm.yml` (`--auto --if-changed`) after `pol-agent-base-preview` succeeds as a canary (`agent-vm-production` environment, `main`-only, no approval gate), or manual dispatch (`target=production\|both`) |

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
| Skills | `/opt/pol-agent/skills/*`, staged by `pack-skills.mjs`. Demos reads matching workspace guides on demand with `read`. |

## Built-in `pol-media-prep` CLI

`pol-media-prep` automatically executes under `/opt/pol-agent/py/bin/python` when present on the VM (falling back to `python3` locally) and emits deterministic JSON to stdout (non-zero exit with `{ "ok": false, "error": ... }` on failure):

- `pol-media-prep deck <input.pptx|input.pdf> --out <dir> [--dpi 150]` — converts `.pptx` via headless `soffice` with an isolated temporary `-env:UserInstallation=file://...` profile, renders `slide-001.png..slide-NNN.png` via PyMuPDF (or `pdftoppm`), and extracts per-slide `title`, `bullets`, `text`, `notes`, `imagePath`, `width`, and `height` into `<dir>/deck-manifest.json`.
- `pol-media-prep audio <input-media-or-captions> --out <dir> [--chunk-sec 600]` — normalizes `.srt`, `.vtt`, JSON, or bracketed transcripts into `<dir>/transcript-cues.json`, or probes audio/video streams with `ffprobe` and splits recordings into mono 16 kHz `.m4a`/`.mp3` chunks indexed by `<dir>/audio-manifest.json`. See [Recording Materials](../../packages/srv-demos/skills/recording-materials/SKILL.md) for authorized transcription.
- `pol-media-prep align --deck <deck-manifest.json> --transcript <transcript-cues.json> [--flips <flips.json>] --out <aligned.json>` — aligns every cue to slides using explicit `arc/flip` timestamps or monotonic lexical + time-window dynamic programming, writing slide-grouped sections and a 100% cue coverage audit.

## On-demand skills

Demos serves `skill://<name>` from the host, including Bot-specific overrides. It syncs the [portable skills](../../packages/srv-demos/skills/) and their resources to each Bot’s `.agents/skills/`. The base VM gets a snapshot at its next refresh, not a second set of editorial instructions. Edit the portable guides rather than duplicating them here. Press actions, references and assets match the [Press kit](../../.agents/skills/press/SKILL.md); the portable entry adds Canvas delivery rules.

The [VM Garden guide](skills/garden-creator-site/SKILL.md) is the exception: its four-template builder, validator and capture scripts differ from the portable static preview. It reuses the repository’s `.agents/skills/garden-creator-site/` scripts and Garden Studio renderer. Packed files count toward the VM content digest. An edit only to portable skills does not trigger a base refresh. Existing VM clones keep their previous tools until replaced. Before enabling personal editorial work on an older computer, save and verify the workspace checkpoint, wait for all leases to end and refresh the computer from the verified image. If `pol-offline` or user namespaces are unavailable, processing fails without retrying on the network.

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

`pol-mcp-read` is a read-only CLI helper, not a Demos model tool. Keep owner credentials and signing keys off the VM. Never retry denied operations via another tool. Demos uses the [host connector](../../packages/svc-city-mcp/src/pol-mcp.ts) through `codemode` and the [tool gate](../../packages/srv-demos/src/tool-gate.ts). The [VM pool](../../packages/srv-demos/src/vm-pool.ts) manages the remote workspace.
