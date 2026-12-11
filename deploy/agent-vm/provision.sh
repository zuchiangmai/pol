#!/usr/bin/env bash
set -euo pipefail
trap 'echo "PROVISION FAILED (line $LINENO)"' ERR

SRC="${1:?usage: provision.sh <source dir>}"
PI_VERSION="1.6.0"
PY=/opt/pol-agent/py

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update -q
sudo apt-get install -y -q --no-install-recommends \
  libreoffice-impress-nogui libreoffice-writer-nogui \
  fonts-noto-cjk fonts-noto-color-emoji \
  poppler-utils librsvg2-bin imagemagick pandoc ffmpeg \
  ripgrep fd-find jq zstd sqlite3

if [ "$(pi --version 2>/dev/null | head -1)" != "$PI_VERSION" ]; then
  sudo npm install -g "@earendil-works/pi-coding-agent@$PI_VERSION"
fi

sudo mkdir -p /opt/pol-agent
sudo chown "$(id -un)":"$(id -gn)" /opt/pol-agent
[ -x "$PY/bin/python" ] || uv venv "$PY"
uv pip install --python "$PY/bin/python" -q \
  python-pptx pymupdf python-docx openpyxl pypdf markdown \
  pillow numpy matplotlib beautifulsoup4 requests

if [ ! -x /usr/local/bin/pol-py ]; then
  printf '#!/bin/sh\nexec %s/bin/python "$@"\n' "$PY" | sudo tee /usr/local/bin/pol-py >/dev/null
  sudo chmod 755 /usr/local/bin/pol-py
fi

rm -rf /opt/pol-agent/skills.new
cp -R "$SRC/skills" /opt/pol-agent/skills.new
rm -rf /opt/pol-agent/skills
mv /opt/pol-agent/skills.new /opt/pol-agent/skills

fc-cache -f >/dev/null

fail=0
for b in pi node python3 pol-py soffice pdftoppm pdftotext rsvg-convert convert pandoc ffmpeg ffprobe rg jq zstd sqlite3; do
  command -v "$b" >/dev/null || { echo "missing: $b"; fail=1; }
done
pol-py -c 'import pptx, pymupdf, docx, openpyxl, pypdf, markdown, PIL, numpy, matplotlib, bs4, requests' || fail=1
fc-list :lang=zh family | grep -q "Noto Sans CJK" || { echo "missing: Noto Sans CJK"; fail=1; }
for s in archive-curator community-clerk illustrated-article; do
  [ -f "/opt/pol-agent/skills/$s/SKILL.md" ] || { echo "missing skill: $s"; fail=1; }
done
echo "pi $(pi --version | head -1) · node $(node -v) · $(soffice --version | head -1)"
[ "$fail" = 0 ] && echo "PROVISION OK" || { echo "PROVISION FAILED"; exit 1; }
