#!/usr/bin/env bash
set -euo pipefail
trap 'echo "PROVISION FAILED (line $LINENO)"' ERR

SRC="${1:?usage: provision.sh <source dir> [full|cli] [content-sha] [provision-sha]}"
MODE="${2:-full}"
CONTENT_SHA="${3:-}"
PROVISION_SHA="${4:-}"
PY=/opt/pol-agent/py

if [ "$MODE" = full ]; then
  export DEBIAN_FRONTEND=noninteractive
  sudo apt-get update -q
  sudo apt-get install -y -q --no-install-recommends \
    libreoffice-impress-nogui libreoffice-writer-nogui libreoffice-calc-nogui \
    fonts-noto-cjk fonts-noto-core fonts-noto-color-emoji \
    poppler-utils qpdf librsvg2-bin imagemagick libheif-examples pandoc ffmpeg \
    bubblewrap ripgrep fd-find jq zstd zip unzip sqlite3

  if command -v pi >/dev/null 2>&1; then
    sudo npm uninstall -g @earendil-works/pi-coding-agent >/dev/null 2>&1 || true
  fi

  sudo mkdir -p /opt/pol-agent
  sudo chown "$(id -un)":"$(id -gn)" /opt/pol-agent
  npm install --prefix /opt/pol-agent --no-save --no-audit --no-fund --ignore-scripts playwright@1.62.1
  PLAYWRIGHT_BROWSERS_PATH=0 /opt/pol-agent/node_modules/.bin/playwright install --with-deps --only-shell chromium
  sudo apt-get clean
  sudo rm -rf /var/lib/apt/lists/*
  [ -x "$PY/bin/python" ] || uv venv "$PY"
  uv pip install --python "$PY/bin/python" -q --no-cache \
    python-pptx pymupdf python-docx openpyxl xlrd pypdf reportlab markdown \
    pillow pillow-heif numpy pandas tabulate matplotlib seaborn \
    beautifulsoup4 lxml pyyaml requests
  uv cache clean >/dev/null 2>&1 || true
  rm -rf "${XDG_CACHE_HOME:-$HOME/.cache}/uv"

  if [ ! -x /usr/local/bin/pol-py ]; then
    printf '#!/bin/sh\nexec %s/bin/python "$@"\n' "$PY" | sudo tee /usr/local/bin/pol-py >/dev/null
    sudo chmod 755 /usr/local/bin/pol-py
  fi
  fc-cache -f >/dev/null
fi

sudo npm install -g --offline --no-audit --no-fund --ignore-scripts "$SRC/pol.tgz"
sudo npm cache clean --force >/dev/null 2>&1 || true
sudo install -m 755 "$SRC/bin/pol-offline" /usr/local/bin/pol-offline
sudo install -m 755 "$SRC/bin/pol-media-prep" /usr/local/bin/pol-media-prep
sudo install -m 755 "$SRC/bin/pol-mcp-read" /usr/local/bin/pol-mcp-read
if [ -f "$SRC/pi-env" ]; then
  sudo install -m 755 "$SRC/pi-env" /usr/local/bin/pi-env
fi

rm -rf /opt/pol-agent/skills.new
cp -R "$SRC/skills" /opt/pol-agent/skills.new
rm -rf /opt/pol-agent/skills
mv /opt/pol-agent/skills.new /opt/pol-agent/skills

fail=0
for b in pi-env pol pol-mcp-read node python3 pol-py pol-media-prep soffice pdftoppm pdftotext rsvg-convert convert pandoc ffmpeg ffprobe rg jq zstd sqlite3; do
  command -v "$b" >/dev/null || { echo "missing: $b"; fail=1; }
done
pi-env --version | grep -E '^pi-env [0-9]+\.[0-9]+\.[0-9]+' >/dev/null || { echo "broken: pi-env"; fail=1; }
pol-py -c 'import pptx, pymupdf, docx, openpyxl, pypdf, markdown, PIL, numpy, matplotlib, bs4, requests' || fail=1
if [ "$MODE" = full ]; then
  (
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    pol-offline "$work" /workspace sh -ec '
      pi-env --version
      node -e "require(\"node:fs\").writeFileSync(\"note\", \"ok\")"
      test "$(cat note)" = ok
      pol-py -c "from pptx import Presentation; p=Presentation(); p.slides.add_slide(p.slide_layouts[6]); p.save(\"deck.pptx\")"
      soffice --headless --convert-to pdf deck.pptx
      pdftotext deck.pdf -
      ffmpeg -v error -f lavfi -i anullsrc -t 0.1 -f null -
    '
  )
  for b in heif-convert qpdf zip unzip; do
    command -v "$b" >/dev/null || { echo "missing: $b"; fail=1; }
  done
  pol-py -c 'import pandas, tabulate, xlrd, pillow_heif, seaborn, reportlab, lxml, yaml; pillow_heif.register_heif_opener(); md = pandas.DataFrame({"col_x": [42]}).to_markdown(index=False); assert "col_x" in md and "42" in md and "|" in md' || fail=1
fi
pol-media-prep --help >/dev/null || { echo "broken: pol-media-prep"; fail=1; }
fc-list :lang=zh family | grep -q "Noto Sans CJK" || { echo "missing: Noto Sans CJK"; fail=1; }
for s in archive-curator archive-reading careful-translation community-clerk editorial-review event-recap garden-creator-site press post-and-zupost post-distribution recording-materials writing; do
  [ -f "/opt/pol-agent/skills/$s/SKILL.md" ] || { echo "missing skill: $s"; fail=1; }
done
(
  test_home="$(mktemp -d)"
  trap 'rm -rf "$test_home"' EXIT
  export HOME="$test_home" XDG_DATA_HOME="$test_home"
  cd "$test_home"
  kit=/opt/pol-agent/skills/garden-creator-site
  node "$kit/scripts/site.mjs" init site
  printf '%s' '{"name":"Test","tagline":"Preview"}' > site/profile.json
  printf '%s' '<html><head><title>Test</title></head><body><header><span data-locale></span></header><h1>Test</h1>{{#events}}<p>{{title}}</p>{{/events}}</body></html>' > site/home.html
  node "$kit/scripts/site.mjs" build site
  node "$kit/files.mjs" site/dist | jq -e '.[0].path == "site/dist/home.html"' >/dev/null
  node "$kit/capture.mjs" site/dist screenshots
  test -s screenshots/desktop.jpg
  test -s screenshots/mobile.jpg
  node --input-type=module - "$kit" <<'JS'
import assert from "node:assert/strict";
const { captureGarden } = await import(process.argv[2] + "/capture.mjs");
const bytes = Buffer.from('<!doctype html><div style="width:600px">Mobile overflow</div>');
await assert.rejects(captureGarden([{ path: "/index.html", type: "text/html", bytes }]), /390px Garden preview: horizontal overflow/);
const faint = new TextEncoder().encode('<!doctype html><body style="background:#15294a"><p data-intro style="color:#182c48">About this artist</p></body>');
await assert.rejects(captureGarden([{ path: "/index.html", type: "text/html", bytes: faint }]), /intro contrast/);
JS
  tar -xzf "$SRC/pol.tgz"
  (cd package && sha256sum pol.mjs chunks/*.mjs) > pol.sha256
  (cd "$(dirname "$(readlink -f "$(command -v pol)")")" && sha256sum --quiet -c "$test_home/pol.sha256")
  pol --list --json | jq -se 'length == 1 and (.[0].apps | length > 0)' >/dev/null
  pol poap --schema | jq -se 'length == 1 and .[0].commands.list.effect == "read"' >/dev/null
  pol poap list --local --json | jq -se 'length == 1 and .[0].ok == true' >/dev/null
  expected="$(jq -er '.version' package/package.json)"
  test "$(pol-mcp-read --check)" = "pol $expected"
  install -m 644 pol.sha256 /opt/pol-agent/pol.sha256
)
echo "$(pol --version) · $(pi-env --version | head -1) · node $(node -v) · $(soffice --version | head -1) · disk $(df -h / | awk 'NR==2{print $3"/"$2}')"
if [ "$fail" != 0 ]; then echo "PROVISION FAILED"; exit 1; fi
if [ "$MODE" = full ] && [ -n "$PROVISION_SHA" ]; then
  printf '%s\n' "$PROVISION_SHA" > /opt/pol-agent/provision.sha256
fi
if [ -n "$CONTENT_SHA" ]; then
  printf '%s\n' "$CONTENT_SHA" > /opt/pol-agent/content.sha256
fi
echo "PROVISION OK"
