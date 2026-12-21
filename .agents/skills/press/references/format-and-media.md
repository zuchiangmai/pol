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

In a Post draft use **short key phrases** in paragraph text when they help a first skim. Send paired double asterisks inside the text, never raw HTML or hand-counted offsets. The host stores clean text plus bold ranges. Keep each paragraph within 4,000 characters. Leave titles, subtitles, leads, headings, quotations, captions, alt text and source fields plain.

For Recaps, use the following source fields.

- Supply `body.eventRef` only for the matching Archive event. List verified speakers for this session in `body.speakers`. Omit names without evidence. Event hosts, operators and uploaders receive no automatic credit.
- Preserve the selected edition’s language, speaker names, source references and image order when revising. Translate the optional subtitle with the lead for a new language. Never transfer an unrelated event’s credits.
- Put verified recording times in `timeLabel` on direct quotes. Paraphrase if the exact words or time cannot be checked.
- Keep `alt` separate from `caption` on image blocks. Describe only what the source image supports, in up to 1,000 characters. Leave room photos without visible captions. Mark at most one distinct image with `cover: true`.

### Portable Article JSON for offline HTML and PDF

Use `dek` for the short subtitle when present and begin `blocks` with the full opening paragraph. If there is no subtitle, put the opening paragraph in `dek` once. Preserve the source text and keep the two formats distinct.

Write UTF-8 JSON. For local Markdown and portable HTML, mark optional emphasis in a body paragraph with paired `**` around a short phrase on one line. In portable JSON this applies only to `type: "p"`. Keep citation markers outside the phrase and leave spaces at English word boundaries. The renderer escapes HTML. Preserve the same emphasis by meaning across languages. For plain-text destinations deliver clean prose without asterisks or HTML. Keep emphasis out of the lead and source metadata.

Fictional field mapping only. Use the source's own language, order, media and evidence. Omit unavailable fields.

```json
{
  "lang": "en",
  "kicker": "Recap",
  "title": "Measuring rainfall",
  "dek": "Two neighbouring gardens logged different rainfall totals. The gardeners swapped gauges to find out how much of the difference travelled with the instruments.",
  "blocks": [
    {"type": "p", "text": "The field course covered instrument placement and calibration.[1]"},
    {"type": "image", "asset": "photo-001", "alt": "Two rain gauges beside a fence", "source": "Event photograph · photo-001"},
    {"type": "h2", "text": "Gauge placement"},
    {"type": "p", "text": "Swapping the gauges keeps **the two sampling sites** fixed."},
    {"type": "image", "asset": "slide-004", "alt": "Two plots with the gauge labels reversed", "caption": "Follow gauge A from the open plot to the fence.", "source": "Slide 4"}
  ],
  "notes": [{"text": "Field course handout, page 4"}]
}
```

- `byline` displays only verified speakers for a `Recap` and authors for an `Article`. Keep `contributor` metadata out of this text.
- In Markdown place the italic slide caption (`*caption*`) directly on the next line below the image, without a blank line. Leave room photos uncaptioned.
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
