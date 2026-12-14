# Agent cloud VM (`pol-agent-base`)

Every agent job runs `pi` inside an exe.dev VM. The sandbox backend clones each job VM from `pol-agent-base` (`exeBaseVm` in `packages/svc-agent/src/agent.ts`), so whatever is installed here is what every job can use.

## What the base VM holds

| Area | Contents |
|---|---|
| Agent | `pi` (`@earendil-works/pi-coding-agent`, pinned in `provision.sh`), Node 22 |
| Pol CLI & MCP | `pol` built from the applying checkout with `scripts/pack-cli.ts` (`pol mcp --compact` exposes `pol.apps`, `pol.describe`, `pol.call`) |
| Media & deck CLI | `/usr/local/bin/pol-media-prep` (`bin/pol-media-prep`): deterministic JSON subcommands `deck`, `audio`, and `align` |
| Python | venv `/opt/pol-agent/py`, run as `pol-py`: python-pptx, PyMuPDF, python-docx, openpyxl, pypdf, markdown, Pillow, NumPy, Matplotlib, Beautiful Soup, requests |
| Documents | LibreOffice Impress and Writer (headless `soffice`), poppler (`pdftoppm`, `pdftotext`), pandoc |
| Images and media | `rsvg-convert`, ImageMagick, `ffmpeg`, `ffprobe` |
| Fonts | Noto Sans CJK, Noto Color Emoji |
| Search and data | ripgrep, fd, jq, sqlite3, zstd |
| Skills | `/opt/pol-agent/skills/*`, copied from `skills/` here; `pi` indexes frontmatter with `--skill` and reads full `SKILL.md` bodies on demand |

## Built-in `pol-media-prep` CLI

`pol-media-prep` automatically executes under `/opt/pol-agent/py/bin/python` when present on the VM (falling back to `python3` locally) and emits deterministic JSON to stdout (non-zero exit with `{ "ok": false, "error": ... }` on failure):

- `pol-media-prep deck <input.pptx|input.pdf> --out <dir> [--dpi 150]` — converts `.pptx` via headless `soffice` with an isolated temporary `-env:UserInstallation=file://...` profile, renders `slide-001.png..slide-NNN.png` via PyMuPDF (or `pdftoppm`), and extracts per-slide `title`, `bullets`, `text`, `notes`, `imagePath`, `width`, and `height` into `<dir>/deck-manifest.json`.
- `pol-media-prep audio <input-media-or-captions> --out <dir> [--chunk-sec 600]` — normalizes `.srt`, `.vtt`, JSON, or bracketed transcripts into `<dir>/transcript-cues.json`, or probes audio/video streams with `ffprobe` and splits recordings into mono 16 kHz `.m4a`/`.mp3` chunks in `<dir>/audio-manifest.json` ready for `pol_transcribe_audio`.
- `pol-media-prep align --deck <deck-manifest.json> --transcript <transcript-cues.json> [--flips <flips.json>] --out <aligned.json>` — aligns every cue to slides using explicit `arc/flip` timestamps or monotonic lexical + time-window dynamic programming, writing slide-grouped sections and a 100% cue coverage audit.

## On-demand creator & city skills (`skills/*/SKILL.md`)

| Skill | Purpose |
|---|---|
| `recording-materials` | Audio/video, deck, and ZuTalk/SRT/VTT intake (`pol-media-prep audio`/`deck`, `pol_transcribe_audio`, `archive.recordings`/`exportTranscript`) with filler cleanup and timestamp preservation |
| `careful-translation` | Zero-omission bilingual translation (`zh-Hans` <-> `en`) with upfront glossary/tone lock, batched translation, 1:1 anchor & paragraph count audit, and idiomatic prose polish |
| `archive-manuscript` | Slide-aligned Archive `Manuscript` (`arc/article`) synthesis and verification, delivered via `archive.addDeck`/`saveFlips`/`saveArticle` (`pol_propose_actions`), `pol_publish_city_archive`, or `archive_batch` |
| `illustrated-article` | Thesis-driven illustrated articles combining rendered slide PNGs, `pol_draw_illustration`, or `Noto Sans CJK SC` vector figures, delivered via `pol_deliver_draft` (`post_article`) |
| `post-and-zupost` | Sync articles, threads, and staged media to Pol `Post`, coordinate direct API channels or `ZuPost` browser-extension draft filling (`zupost-city-bridge`), and verify `post/note` publication receipts |
| `archive-curator` | Deduplicate and tag event transcripts, decks, photos, and links into Archive collections via `pol mcp --compact` and `archive_batch` deliverables |
| `community-clerk` | Grounded operational briefings, weekly digests, and bulletin notices via `pol mcp --compact`, `pol_search_records`, and `pol_deliver_draft` |

## Changing it

1. Check out the Pol revision you want `pi` to use. Install the repository dependencies with `npm ci`.
2. Back up the VM: `cp pol-agent-base pol-agent-base-bak-YYYYMMDD` (exe.dev), then `pause` the copy.
3. With `EXE_TOKEN` set for the agent account, run `deploy/agent-vm/apply.sh --cli-only [vm-name]` on an existing base VM to refresh `pol` CLI, `pol-media-prep`, and all 7 skills atomically without changing egress. For a full provision, omit `--cli-only`. The script builds a standalone CLI tarball locally and sends it with `provision.sh`, `bin/`, and `skills/` in chunks. It checks SHA-256 on the VM before installation. It resumes a paused VM and opens egress to `all` only during a full provision. On exit it restores the egress policy and pause state.

`provision.sh` installs the local CLI tarball with npm, installs `/usr/local/bin/pol-media-prep` (`chmod 755`), atomically swaps `/opt/pol-agent/skills`, checks binaries, Python modules, `pol-media-prep --help`, fonts, and all 7 `SKILL.md` files, then runs `pol --list --json`, `pol poap --schema`, and `pol poap list --local --json` with a disposable home directory. These checks verify offline discovery and execution without requiring a user identity or city data.

For public reads `pi` inherits `POL_CITY` when the job permits online record access. The CLI returns `sync.settled=false` on incomplete synchronization. Offline jobs use `POL_LOCAL=1`. Keep owner credentials on the device and use `pol_propose_actions` for device commands.

Skill files name pol tools as the `pi` bridge registers them: `pol_` plus the gate tool name (`buildPolPiBridgeSource` in `packages/svc-agent/src/gate.ts`), for example `pol_search_records` and `pol_deliver_draft`.
