# Media Preparation, Portable JSON & Deterministic Gate

Keep raw media processing, working ledgers, timestamps, and rejected thumbnails inside a private local directory (`work/`), never inside reader-facing prose.

## 1. Preparing Slides, Photos & Audio Locally

Run offline from the `press` skill directory (Python 3.10+):

```sh
python3 scripts/prepare.py \
  --deck materials/slides.pptx \
  --photos materials/photos \
  --audio materials/recording.m4a \
  --transcript materials/transcript.md \
  --out work/media
```

- **Slides (`--deck`)**: Converts `.pptx` (via headless LibreOffice with macros disabled) or `.pdf` into `1920px` PNGs via `Pillow` + `pypdfium2`, recording extracted text and page geometry (`width / height >= 1.25` identifies landscape slide decks, including `.pptx.pdf` exports) in `work/media/manifest.json`.
- **Photos (`--photos`)**: Strips EXIF metadata, applies orientation, and builds labeled JPEG contact sheets under `work/media/contacts/`. Reopen every finalist slide and photo at full resolution before selecting or captioning—never trust contact-sheet thumbnails or extracted text alone.
- **Offline audio chunking & gap audit (`python3 scripts/transcript.py`)**:
  When raw audio lacks a complete time-coded transcript, segment into contiguous 5-minute 16 kHz mono WAVs, run local Whisper/MLX recognition, and merge with coverage checks:
  ```sh
  ffmpeg -n -i materials/recording.m4a -map 0:a:0 -ac 1 -ar 16000 -c:a pcm_s16le \
    -f segment -segment_time 300 -reset_timestamps 1 work/parts/part-%03d.wav
  python3 scripts/transcript.py --wav-dir work/parts --json-dir work/recognized \
    --out work/listening.txt --gap-seconds 30 --duration-seconds <audio.duration_seconds>
  ```
  Inspect stderr for uncovered `>= 30s` intervals or empty chunks; listen to distinguish trailing room silence from truncated speech, and read through the final closing Q&A line.

## 2. Delivery formats

### Post drafts

For `pol_deliver_draft`, send `kind` as `post_article`, a topic-led `title` and a private review `summary`. Put `workKind` (`recap`), `lang`, optional `subtitle`, full `lead` and ordered `blocks` inside `body`. Keep the subtitle to a single line of at most 160 characters. Omit it if redundant. Keep transcript caption tracks separate. Start the blocks after the lead and include each figure and source link once. Never copy the byline into the title. Deliver drafts for review only.

For Recaps, use the following source fields.

- Supply `body.eventRef` only for the matching Archive event. List verified speakers for this session in `body.speakers`. Omit names without evidence. Event hosts, operators and uploaders receive no automatic credit.
- Preserve the selected edition’s language, speaker names, source references and image order when revising. Translate the optional subtitle with the lead for a new language. Never transfer an unrelated event’s credits.
- Put verified recording times in `timeLabel` on direct quotes. Paraphrase if the exact words or time cannot be checked.
- Keep `alt` separate from `caption` on image blocks. Describe only what the source image supports, in up to 1,000 characters. Leave room photos without visible captions. Mark at most one distinct image with `cover: true`.

### Portable Article JSON for offline HTML and PDF

Use `dek` for the short subtitle when present and begin `blocks` with the full opening paragraph. If there is no subtitle, put the opening paragraph in `dek` once. Preserve the source text and keep the two formats distinct.

Write plain UTF-8 JSON (`render.py` escapes markup):

```json
{
  "lang": "zh-Hans",
  "kicker": "Recap",
  "title": "述情障碍为什么会伤心脏",
  "dek": "控制 11 项常规风险因子后，TAS-26 量表每高 1 分，20 年心血管死亡风险上升 1.2%。",
  "byline": "Speaker: Bolek Kerouš",
  "cover": {
    "asset": "photo-001",
    "alt": "Bolek Kerouš speaking beside the longevity biotech to emotions slide",
    "source": "Event photograph · photo-001"
  },
  "blocks": [
    {"type": "quote", "text": "早年解决自己的述情障碍时，我顺着论文一路读下去……", "source": "Bolek Kerouš · 4Seas Chiang Mai, 2026-12-18"},
    {"type": "p", "text": "2010 年《心身医学》发表过一项追踪 20 年的芬兰队列研究……[1]"},
    {"type": "h2", "text": "修道院里的男女寿命差"},
    {"type": "image", "asset": "slide-004", "caption": "巴伐利亚修道院对照数据：吃住拉齐后男女寿命差从约 5 年缩至约 1 年。", "alt": "Bar chart comparing lifespan gap in general population vs monks and nuns", "source": "Slide 4 · Bavarian cloister study"},
    {"type": "image", "asset": "photo-002", "alt": "4Seas room discussion with prevalence slide on screen", "source": "Event photograph · photo-002"}
  ],
  "notes": [{"text": "Tolmunen et al., Psychosomatic Medicine 2010; 72(2):187–191."}],
  "evidence": [{"text": "cardiovascular disease and death is the biggest killer", "at": "00:11:53"}]
}
```

- `byline` displays only verified speakers for a `Recap` and authors for an `Article`. Keep `contributor` metadata out of this text.
- `image` figures: Every `slide` requires a concise read-the-plot `caption` and `Slide N` in `source`. Every on-site `photo` **omits `caption`** in `--mode recap` (rendering `<figure class="photo">` without `<figcaption>`) and records `photo-NNN` in `source`.
- `notes` & `evidence`: Number inline citations `[1]`, `[2]` in order matching `notes`. Put timestamped transcript excerpts in `evidence` (`HH:MM:SS`) for `check.py` audio-bound verification (`render.py` strips `evidence` from reader output).
- **Optional newly drawn charts**: Use authentic supplied slides/figures first. Draw a clean mobile-legible bar or line plot locally only when explicitly requested from a verified numeric table; credit the data and mark the chart as newly drawn.

## 3. Structural Tell Scan, Hard Gate & Offline Render

Run both the structural tell scanner and the deterministic validator before delivery:

```sh
python3 scripts/scan_tells.py work/draft.md
python3 scripts/check.py --mode recap --article work/draft.md
python3 scripts/check.py --mode recap --article work/draft.json --manifest work/media/manifest.json
python3 scripts/render.py --article work/draft.json --manifest work/media/manifest.json --out work/press.html
```

- Omit `--mode recap` for standalone `Article` drafts that allow captioned photographs; add `--original work/first.json` to `check.py` to enforce `1:1` block/figure/URL parity on translations.
- Open `work/press.html` at desktop and mobile widths to verify cover crop, slide legibility, uncaptioned room photos, keyboard zoom, and closing disclaimer before handing off.
