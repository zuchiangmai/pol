"""Check article structure, source references, Recap visual/timestamp rules and optional transcript excerpts offline."""

import argparse
import json
import math
import re
import unicodedata
from html.parser import HTMLParser
from pathlib import Path

from render import entries, field, index_assets, note_html

VISIBLE_TIMESTAMP_RE = re.compile(r"(?:\[\d{1,2}:\d{2}(?::\d{2})?\]|@\d{1,2}:\d{2}(?::\d{2})?)")
SELF_ANNOUNCING_H2_RE = re.compile(
    r"^(?:先看结论|核心结论|核心要点|核心干货|一句话总结|内容摘要|全文总结|总结与展望|结语|小结|"
    r"TL;?DR|Key\s+Takeaways?|Executive\s+Summary|Bottom\s+Line|In\s+Conclusion|Summary)\s*[:：]?$",
    re.I,
)
MD_IMAGE_RE = re.compile(r"^!\[([^\]]*)\]\(([^)]+)\)\s*$")
MD_ITALIC_CAPTION_RE = re.compile(r"^(?:\*(?!\*)[^*\n]+\*|_(?!_)[^_\n]+_)\s*$")
ROOM_PHOTO_TOKEN_RE = re.compile(r"(?:^|[\W_])(room|cover|onsite|on-site|photo|audience)(?:$|[\W_0-9])", re.I)
SLIDE_FIG_TOKEN_RE = re.compile(r"(?:^|[\W_])(slide|fig|figure|chart|scan|diagram|plot)(?:$|[\W_0-9])", re.I)


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def figures(article):
    if "cover" in article:
        yield article["cover"]
    for block in entries(article, "blocks"):
        if block.get("type") == "image":
            yield block


def check_recap_heading(text, level):
    if VISIBLE_TIMESTAMP_RE.search(text):
        raise ValueError("visible timestamps are not allowed in recap headings")
    if level == "h2" and SELF_ANNOUNCING_H2_RE.match(text.strip()):
        raise ValueError(
            f"self-announcing summary heading '{text.strip()}' is an AI tell; "
            "open directly on the concrete finding or name the subject"
        )


def check_recap_prose(text):
    if VISIBLE_TIMESTAMP_RE.search(text):
        raise ValueError("visible timestamps are not allowed in recap prose")


def has_optional_caption(figure):
    if not isinstance(figure, dict) or "caption" not in figure or figure["caption"] is None:
        return False
    value = figure["caption"]
    if not isinstance(value, str):
        raise ValueError("expected nonempty text for caption")
    return bool(value.strip())


def check_figures(article, manifest, directory, mode="article"):
    assets = index_assets(manifest, directory)
    pages = {item["id"]: item.get("slide") for item in manifest["assets"]}
    used = set()
    for figure in figures(article):
        identifier = field(figure, "asset")
        if identifier not in assets:
            raise ValueError(f"unknown asset {identifier}")
        kind, path = assets[identifier]
        if path in used:
            raise ValueError(f"duplicate figure {identifier}")
        used.add(path)
        if not path.is_file():
            raise ValueError(f"missing image for {identifier}")
        field(figure, "alt")
        source = field(figure, "source")
        captioned = has_optional_caption(figure)
        if kind == "slide":
            if not captioned:
                raise ValueError(f"expected nonempty text for caption on {identifier}")
            page = pages[identifier]
            if type(page) is not int or page < 1:
                raise ValueError(f"missing slide number for {identifier}")
            if not re.search(rf"(?<![a-z0-9])slide\s+0*{page}(?![a-z0-9])", source, re.I):
                raise ValueError(f"source for {identifier} must include Slide {page}")
        else:
            if mode == "recap" and captioned:
                raise ValueError(f"room photo {identifier} must not have a visible caption in recap mode")
            if not re.search(rf"(?<![\w-]){re.escape(identifier)}(?![\w-])", source, re.ASCII):
                raise ValueError(f"source must include {identifier}")
    return len(used)


def check_structure(article, assets=None, mode="article"):
    field(article, "kicker")
    title = field(article, "title")
    if mode == "recap":
        check_recap_heading(title, "h1")
    if "byline" in article:
        field(article, "byline")
    if "lang" in article and not re.fullmatch(r"[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*",
                                               field(article, "lang")):
        raise ValueError("expected a language tag for lang")
    dek = field(article, "dek")
    if mode == "recap":
        check_recap_prose(dek)
    linked = [dek]
    blocks = entries(article, "blocks")
    if not blocks:
        raise ValueError("expected at least one block")
    for n, block in enumerate(blocks, 1):
        kind = field(block, "type")
        if kind == "image":
            continue
        if kind not in ("p", "h2", "quote"):
            raise ValueError(f"unknown block type {kind}")
        if kind == "h2" and (n == len(blocks) or blocks[n].get("type") == "h2"):
            raise ValueError(f"h2 at block {n} has no content")
        text = field(block, "text")
        if mode == "recap":
            if kind == "h2":
                check_recap_heading(text, "h2")
            else:
                check_recap_prose(text)
        linked.append(text)
        if "source" in block:
            linked.append(field(block, "source"))
    for image in figures(article):
        identifier = image.get("asset") if isinstance(image, dict) else None
        asset_kind = assets[identifier][0] if assets and identifier in assets else None
        source = field(image, "source")
        if asset_kind == "photo":
            if has_optional_caption(image):
                caption = field(image, "caption")
                if mode == "recap":
                    raise ValueError(f"room photo {identifier} must not have a visible caption in recap mode")
                linked.extend((caption, source))
            else:
                linked.append(source)
        else:
            caption = field(image, "caption")
            if mode == "recap":
                check_recap_prose(caption)
            linked.extend((caption, source))
    notes = entries(article, "notes")
    for n, note in enumerate(notes, 1):
        note_html(note, n)
    used = set(re.findall(r"\[([0-9]+)\]", "\n".join(linked)))
    available = {str(i + 1) for i in range(len(notes))}
    if used - available:
        raise ValueError(f"missing note for [{min(used - available)}]")
    if available - used:
        raise ValueError(f"unused note [{min(available - used)}]")


def classify_markdown_image(alt, src):
    name = Path(src.split("?", 1)[0]).name
    if SLIDE_FIG_TOKEN_RE.search(name):
        return "slide"
    if not alt.strip() or ROOM_PHOTO_TOKEN_RE.search(name) or ROOM_PHOTO_TOKEN_RE.search(alt):
        return "photo"
    return "slide"


class _HTMLStructureParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.h1 = []
        self.h2 = []
        self.tables = 0
        self.figures = []
        self.images = []
        self._active_tag = None
        self._buf = []
        self._fig = None
        self._in_figcaption = False
        self._fig_buf = []

    def handle_starttag(self, tag, attrs):
        attr_map = dict(attrs)
        if tag in ("h1", "h2"):
            self._active_tag = tag
            self._buf = []
        elif tag == "table":
            self.tables += 1
        elif tag == "figure":
            classes = set((attr_map.get("class") or "").split())
            data_kind = (attr_map.get("data-kind") or "").strip().lower()
            if "slide" in classes or data_kind == "slide":
                kind = "slide"
            elif "photo" in classes or data_kind in ("photo", "room"):
                kind = "photo"
            else:
                kind = "unknown"
            self._fig = {"kind": kind, "srcs": [], "caption": None}
        elif tag == "img":
            src = attr_map.get("src") or ""
            self.images.append(src)
            if self._fig is not None:
                self._fig["srcs"].append(src)
                if self._fig["kind"] == "unknown":
                    alt = attr_map.get("alt") or ""
                    self._fig["kind"] = classify_markdown_image(alt, src if not src.startswith("data:") else "")
        elif tag == "figcaption" and self._fig is not None:
            self._in_figcaption = True
            self._fig_buf = []

    def handle_data(self, data):
        if self._active_tag is not None:
            self._buf.append(data)
        if self._in_figcaption:
            self._fig_buf.append(data)

    def handle_endtag(self, tag):
        if tag == self._active_tag:
            text = "".join(self._buf).strip()
            if tag == "h1":
                self.h1.append(text)
            elif tag == "h2":
                self.h2.append(text)
            self._active_tag = None
            self._buf = []
        elif tag == "figcaption" and self._in_figcaption:
            if self._fig is not None:
                self._fig["caption"] = "".join(self._fig_buf).strip()
            self._in_figcaption = False
            self._fig_buf = []
        elif tag == "figure" and self._fig is not None:
            if self._fig["kind"] == "unknown":
                self._fig["kind"] = "photo" if not self._fig["caption"] else "slide"
            self.figures.append(self._fig)
            self._fig = None


def check_html_document(text, mode="article"):
    parser = _HTMLStructureParser()
    parser.feed(text)
    if not parser.h1 or not parser.h1[0]:
        raise ValueError("expected nonempty H1 title")
    if mode == "recap":
        for title in parser.h1:
            check_recap_heading(title, "h1")
        for heading in parser.h2:
            check_recap_heading(heading, "h2")
    seen_images = set()
    for src in parser.images:
        if src:
            if src in seen_images:
                raise ValueError("duplicate figure in HTML document")
            seen_images.add(src)
    for idx, fig in enumerate(parser.figures, 1):
        captioned = bool(fig["caption"])
        if fig["kind"] == "slide" and not captioned:
            raise ValueError(f"slide figure {idx} requires a figcaption")
        if mode == "recap" and fig["kind"] == "photo" and captioned:
            raise ValueError(f"room photo figure {idx} must not have a visible caption in recap mode")
    return len(parser.h2) + 1, len(parser.figures) or len(parser.images)


def check_markdown_document(text, mode="article"):
    lines = text.splitlines()
    fence = None
    prose_lines = []
    h1_titles = []
    h2_headings = []
    pending_h2 = None
    image_entries = []
    seen_srcs = set()

    i = 0
    while i < len(lines):
        line = lines[i]
        mf = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if mf:
            marker, rest = mf.group(1), mf.group(2)
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence) and not rest.strip():
                fence = None
            i += 1
            continue
        if fence is not None:
            i += 1
            continue

        stripped = line.strip()
        if stripped.startswith("# ") and not stripped.startswith("## "):
            h1_titles.append(stripped[2:].strip())
            i += 1
            continue
        if stripped.startswith("## ") and not stripped.startswith("### "):
            if pending_h2 is not None:
                raise ValueError(f"h2 '{pending_h2}' has no content")
            heading = stripped[3:].strip()
            h2_headings.append(heading)
            pending_h2 = heading
            i += 1
            continue

        img_match = MD_IMAGE_RE.match(stripped)
        if img_match:
            pending_h2 = None
            alt, src = img_match.group(1), img_match.group(2).strip()
            if src in seen_srcs:
                raise ValueError(f"duplicate figure {src}")
            seen_srcs.add(src)
            has_caption = (i + 1 < len(lines)) and bool(MD_ITALIC_CAPTION_RE.match(lines[i + 1].strip()))
            kind = classify_markdown_image(alt, src)
            image_entries.append((kind, src, has_caption))
            if has_caption:
                if mode == "recap":
                    check_recap_prose(lines[i + 1].strip())
                i += 2
                continue
            i += 1
            continue

        if stripped:
            pending_h2 = None
            prose_lines.append(line)
        i += 1

    if pending_h2 is not None:
        raise ValueError(f"h2 '{pending_h2}' has no content")
    if not h1_titles or not h1_titles[0]:
        raise ValueError("expected nonempty H1 title")

    if "<figure" in text or "<table" in text:
        html_parser = _HTMLStructureParser()
        html_parser.feed(text)
        for idx, fig in enumerate(html_parser.figures, 1):
            captioned = bool(fig["caption"])
            if fig["kind"] == "slide" and not captioned:
                raise ValueError(f"slide figure {idx} requires a figcaption")
            if mode == "recap" and fig["kind"] == "photo" and captioned:
                raise ValueError(f"room photo figure {idx} must not have a visible caption in recap mode")
        figure_total = len(image_entries) + len(html_parser.figures)
    else:
        figure_total = len(image_entries)

    if mode == "recap":
        for title in h1_titles:
            check_recap_heading(title, "h1")
        for heading in h2_headings:
            check_recap_heading(heading, "h2")
        check_recap_prose("\n".join(prose_lines))

    for kind, src, has_caption in image_entries:
        if kind == "slide" and not has_caption:
            raise ValueError(f"slide or data figure {src} requires a caption")
        if mode == "recap" and kind == "photo" and has_caption:
            raise ValueError(f"room photo {src} must not have a visible caption in recap mode")

    block_total = len(h2_headings) + len([line for line in prose_lines if line.strip()])
    return block_total, figure_total


def check_translation(article, original):
    def structure(draft):
        return {
            "block types": [field(item, "type") for item in entries(draft, "blocks")],
            "figure order": [field(item, "asset") for item in figures(draft)],
            "note URLs": [item.get("url") for item in entries(draft, "notes")],
        }
    expected = structure(original)
    for label, values in structure(article).items():
        if values != expected[label]:
            raise ValueError(f"{label} differ from the original")


def normalized(text):
    text = unicodedata.normalize("NFKC", text).casefold()
    return "".join(char for char in text if not char.isspace()
                   and not unicodedata.category(char).startswith("P"))


def check_evidence(article, manifest, directory):
    evidence = entries(article, "evidence") if "evidence" in article else []
    if not evidence:
        return 0
    audio = manifest.get("audio")
    duration = audio.get("duration_seconds") if isinstance(audio, dict) else None
    if type(duration) not in (int, float) or not math.isfinite(duration) or duration <= 0:
        raise ValueError("evidence requires audio.duration_seconds")
    path = directory / "transcript.txt"
    if not path.is_file() or path.is_symlink():
        raise ValueError("evidence requires a prepared transcript.txt")
    transcript = normalized(path.read_text(encoding="utf-8-sig"))
    body = [normalized(item["text"]) for item in article["blocks"] if item["type"] in ("p", "quote")]
    for n, item in enumerate(evidence, 1):
        timestamp = field(item, "at")
        match = re.fullmatch(r"(?:(\d+):)?([0-5]\d):([0-5]\d)", timestamp)
        if not match:
            raise ValueError(f"expected HH:MM:SS timestamp for evidence {n}")
        hours, minutes, seconds = map(int, match.groups("0"))
        if hours * 3600 + minutes * 60 + seconds > duration:
            raise ValueError(f"evidence {n} exceeds audio duration")
        excerpt = normalized(field(item, "text"))
        if not excerpt or not any(excerpt in paragraph for paragraph in body):
            raise ValueError(f"evidence {n} not found in article body")
        if excerpt not in transcript:
            raise ValueError(f"evidence {n} not found in transcript")
    return len(evidence)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--article", required=True, type=Path,
                        help="article JSON, Markdown (.md), or HTML (.html)")
    parser.add_argument("--manifest", type=Path, help="prepared manifest JSON (required for JSON articles)")
    parser.add_argument("--original", type=Path, help="original article JSON for translation checks")
    parser.add_argument("--mode", choices=("article", "recap"), default="article",
                        help="validation profile (default: article)")
    args = parser.parse_args()
    suffix = args.article.suffix.lower()
    try:
        if suffix in (".md", ".markdown"):
            text = args.article.read_text(encoding="utf-8-sig")
            blocks_count, count = check_markdown_document(text, mode=args.mode)
            totals = [(blocks_count, "block"), (count, "figure")]
            print("OK: " + ", ".join(f"{n} {name}{'' if n == 1 else 's'}" for n, name in totals) + ".")
            return
        if suffix in (".html", ".htm"):
            text = args.article.read_text(encoding="utf-8-sig")
            blocks_count, count = check_html_document(text, mode=args.mode)
            totals = [(blocks_count, "block"), (count, "figure")]
            print("OK: " + ", ".join(f"{n} {name}{'' if n == 1 else 's'}" for n, name in totals) + ".")
            return
        if args.manifest is None:
            parser.error("the following arguments are required: --manifest")
        article = load(args.article)
        manifest = load(args.manifest)
        directory = args.manifest.resolve().parent
        assets = index_assets(manifest, directory)
        check_structure(article, assets=assets, mode=args.mode)
        count = check_figures(article, manifest, directory, mode=args.mode)
        if args.original:
            check_translation(article, load(args.original))
        excerpts = check_evidence(article, manifest, directory)
    except (OSError, ValueError, RuntimeError, OverflowError) as error:
        parser.error(str(error))
    totals = [(len(article["blocks"]), "block"), (count, "figure"),
              (len(article["notes"]), "note"), (excerpts, "evidence excerpt")]
    print("OK: " + ", ".join(f"{n} {name}{'' if n == 1 else 's'}" for n, name in totals) + ".")
    if excerpts:
        print("Checked excerpt text and recording bounds only. Confirm timing by listening.")


if __name__ == "__main__":
    main()
