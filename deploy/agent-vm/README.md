# Agent cloud VM (`pol-agent-base`)

Every agent job runs pi inside an exe.dev VM. The sandbox backend clones each job VM from `pol-agent-base` (`exeBaseVm` in `packages/svc-agent/src/agent.ts`), so whatever is installed here is what every job can use.

## What the base VM holds

| Area | Contents |
|---|---|
| Agent | `pi` (`@earendil-works/pi-coding-agent`, pinned in `provision.sh`), Node 22 |
| Python | venv `/opt/pol-agent/py`, run as `pol-py`: python-pptx, PyMuPDF, python-docx, openpyxl, pypdf, markdown, Pillow, NumPy, Matplotlib, Beautiful Soup, requests |
| Documents | LibreOffice Impress and Writer (headless `soffice`), poppler (`pdftoppm`, `pdftotext`), pandoc |
| Images and media | `rsvg-convert`, ImageMagick, ffmpeg |
| Fonts | Noto Sans CJK, Noto Color Emoji |
| Search and data | ripgrep, fd, jq, sqlite3, zstd |
| Skills | `/opt/pol-agent/skills/*`, copied from `skills/` here; pi loads them with `--skill` |

## Changing it

1. Edit `provision.sh` or `skills/`.
2. Back up the VM: `cp pol-agent-base pol-agent-base-bak-YYYYMMDD` (exe.dev), then `pause` the copy.
3. Run `EXE_TOKEN=… deploy/agent-vm/apply.sh [vm-name]`. It resumes the VM if paused, opens egress to `all` while installing, runs `provision.sh`, waits for `PROVISION OK`, then restores the egress policy and pause state.

`provision.sh` is idempotent and ends with a check of every binary, Python module, font, and skill above.

Skill files name pol tools as the pi bridge registers them: `pol_` plus the gate tool name (`ALLOWED_GATE_RPC_TOOLS` in `packages/svc-agent/src/gate.ts`), for example `pol_search_records` and `pol_deliver_draft`.
