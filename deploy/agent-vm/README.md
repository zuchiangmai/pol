# Agent cloud VM (`pol-agent-base`)

Every agent job runs pi inside an exe.dev VM. The sandbox backend clones each job VM from `pol-agent-base` (`exeBaseVm` in `packages/svc-agent/src/agent.ts`), so whatever is installed here is what every job can use.

## What the base VM holds

| Area | Contents |
|---|---|
| Agent | `pi` (`@earendil-works/pi-coding-agent`, pinned in `provision.sh`), Node 22 |
| Pol CLI | `pol` built from the applying checkout with `scripts/pack-cli.ts` |
| Python | venv `/opt/pol-agent/py`, run as `pol-py`: python-pptx, PyMuPDF, python-docx, openpyxl, pypdf, markdown, Pillow, NumPy, Matplotlib, Beautiful Soup, requests |
| Documents | LibreOffice Impress and Writer (headless `soffice`), poppler (`pdftoppm`, `pdftotext`), pandoc |
| Images and media | `rsvg-convert`, ImageMagick, ffmpeg |
| Fonts | Noto Sans CJK, Noto Color Emoji |
| Search and data | ripgrep, fd, jq, sqlite3, zstd |
| Skills | `/opt/pol-agent/skills/*`, copied from `skills/` here; pi loads them with `--skill` |

## Changing it

1. Check out the Pol revision you want pi to use. Install the repository dependencies with `npm ci`.
2. Back up the VM: `cp pol-agent-base pol-agent-base-bak-YYYYMMDD` (exe.dev), then `pause` the copy.
3. With `EXE_TOKEN` set for the agent account, run `deploy/agent-vm/apply.sh --cli-only [vm-name]` on an existing base VM to refresh Pol CLI and the skills without changing egress. For a full provision, omit `--cli-only`. The script builds a standalone CLI tarball locally and sends it with the skills in chunks. It checks SHA-256 on the VM before installation. It resumes a paused VM and opens egress to `all` only during a full provision. On exit it restores the egress policy and pause state.

`provision.sh` installs the local tarball with npm. It checks the binaries, Python modules, fonts and skills, then runs `pol --list --json`, `pol poap --schema` and `pol poap list --local --json` with a disposable home directory. These checks verify offline discovery and execution. They do not require a user identity or city data.

For public reads pi inherits `POL_CITY` when the job permits online record access. The CLI returns `sync.settled=false` on incomplete synchronization. Offline jobs use `POL_LOCAL=1`. Keep owner credentials on the device and use `pol_propose_actions` for device commands.

Skill files name pol tools as the pi bridge registers them: `pol_` plus the gate tool name (`ALLOWED_GATE_RPC_TOOLS` in `packages/svc-agent/src/gate.ts`), for example `pol_search_records` and `pol_deliver_draft`.
