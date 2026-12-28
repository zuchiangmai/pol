"""Render a plain-text article and prepared images as one offline HTML file."""

import argparse
import base64
import hashlib
import json
import re
import tempfile
from html import escape
from io import BytesIO
from pathlib import Path, PureWindowsPath
from string import Template
from urllib.parse import urlsplit

ASSETS = Path(__file__).resolve().parents[1] / "assets"
STRONG = re.compile(r"(?<![A-Za-z0-9_*\\])\*\*(?!\s)([^*\r\n\u2028\u2029]+)(?<![\s\\])\*\*(?![A-Za-z0-9_*])")


def field(record, key):
    value = record.get(key) if isinstance(record, dict) else None
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"expected nonempty text for {key}")
    return value


def entries(record, key):
    value = record.get(key) if isinstance(record, dict) else None
    if not isinstance(value, list) or not all(isinstance(item, dict) for item in value):
        raise ValueError(f"expected a list of objects for {key}")
    return value


def index_assets(manifest, directory):
    index = {}
    for item in entries(manifest, "assets"):
        identifier = field(item, "id")
        if identifier in index:
            raise ValueError(f"duplicate asset {identifier}")
        if field(item, "kind") not in ("slide", "photo"):
            raise ValueError(f"unknown asset kind for {identifier}")
        name = field(item, "path")
        relative = Path(name)
        if PureWindowsPath(name).anchor or ".." in relative.parts or "\\" in name:
            raise ValueError(f"expected a relative image path for {identifier}")
        path = (directory / relative).resolve()
        if directory not in path.parents:
            raise ValueError(f"image path outside the manifest directory for {identifier}")
        index[identifier] = (item["kind"], path)
    return index


def embed(path):
    from PIL import Image

    if not path.is_file():
        raise ValueError(f"missing image {path.name}")
    data = path.read_bytes()
    try:
        with Image.open(BytesIO(data), formats=("JPEG", "PNG")) as image:
            mime = Image.MIME[image.format]
            width, height = image.size
            image.load()
    except (OSError, Image.DecompressionBombError) as error:
        raise ValueError(f"expected a readable PNG or JPEG for {path.name}") from error
    src = "data:" + mime + ";base64," + base64.b64encode(data).decode("ascii")
    return f'src="{src}" width="{width}" height="{height}"'


def note_html(note, number):
    label = escape(field(note, "text"))
    if "url" in note:
        url = field(note, "url")
        parts = urlsplit(url)
        if (parts.scheme not in ("https", "http") or not parts.hostname or
                parts.username is not None or re.search(r"[\s\\\x00-\x1f]", url)):
            raise ValueError(f"expected an HTTP or HTTPS URL for note {number}")
        label = f'<a href="{escape(url)}" rel="noreferrer">{label}</a>'
    return f'<li id="note-{number}">{label}</li>'


def render(article, assets):
    notes = entries(article, "notes")
    lang = field(article, "lang") if "lang" in article else "en"
    if not re.fullmatch(r"[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*", lang):
        raise ValueError("expected a language tag such as en or zh-Hans for lang")

    def linked(value):
        def link(match):
            n = match[1]
            if int(n) > len(notes):
                return match[0]
            return f'<sup><a href="#note-{n}" aria-label="Note {n}">[{n}]</a></sup>'
        return re.sub(r"\[([1-9][0-9]*)\]", link, escape(value))

    def figure(item, cover=False):
        identifier = field(item, "asset")
        if identifier not in assets:
            raise ValueError(f"unknown asset {identifier}")
        kind, path = assets[identifier]
        picture = embed(path)
        alt = escape(field(item, "alt"))
        classes = "cover " + kind if cover else kind
        raw_caption = item.get("caption") if isinstance(item, dict) else None
        if kind == "photo" and (raw_caption is None or (isinstance(raw_caption, str) and not raw_caption.strip())):
            if isinstance(item, dict) and "source" in item:
                field(item, "source")
            return f'<figure class="{classes}"><img {picture} alt="{alt}"></figure>'
        caption = linked(field(item, "caption"))
        source = linked(field(item, "source"))
        return (
            f'<figure class="{classes}"><img {picture} alt="{alt}">'
            f'<figcaption>{caption}<small>{source}</small></figcaption></figure>'
        )

    blocks = []
    for item in entries(article, "blocks"):
        kind = field(item, "type")
        if kind == "image":
            blocks.append(figure(item))
            continue
        if kind not in ("p", "h2", "quote"):
            raise ValueError(f"unknown block type {kind}")
        text = linked(field(item, "text"))
        source = f'<small>{linked(field(item, "source"))}</small>' if "source" in item else ""
        if kind == "quote":
            blocks.append(f'<blockquote><p>{text}</p>{source}</blockquote>')
        elif kind == "h2":
            blocks.append(f'<h2>{text}{source}</h2>')
        else:
            text = STRONG.sub(r"<strong>\1</strong>", text)
            blocks.append(f'<p>{text}{source}</p>')

    notes_html = notes_link = ""
    if notes:
        items = "\n".join(note_html(note, n) for n, note in enumerate(notes, 1))
        notes_html = f'<footer id="notes"><h2>Source Notes</h2><ol>{items}</ol></footer>'
        notes_link = '<a href="#notes">Source Notes</a>'
    byline = ""
    if "byline" in article:
        byline = f'<p class="byline">{escape(field(article, "byline"))}</p>'

    source = (ASSETS / "article.html").read_text(encoding="utf-8")
    for needle, placeholder in (('<html lang="en">', '<html lang="$lang">'), ("<style></style>", "<style>$css</style>")):
        if source.count(needle) != 1:
            raise RuntimeError(f"expected template marker {needle}")
        source = source.replace(needle, placeholder, 1)
    template = Template(source)
    script = (ASSETS / "zoom.js").read_text(encoding="utf-8")
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    return template.substitute(
        css=(ASSETS / "article.css").read_text(encoding="utf-8"),
        script=script, digest=digest, lang=lang,
        title=escape(field(article, "title")), kicker=escape(field(article, "kicker")),
        dek=linked(field(article, "dek")), byline=byline,
        cover=figure(article["cover"], True) if "cover" in article else "",
        blocks="\n".join(blocks), notes=notes_html, notes_link=notes_link,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--article", required=True, type=Path, help="article JSON")
    parser.add_argument("--manifest", required=True, type=Path, help="prepared manifest JSON")
    parser.add_argument("--out", required=True, type=Path, help="destination HTML file")
    args = parser.parse_args()
    try:
        article = json.loads(args.article.read_text(encoding="utf-8-sig"))
        manifest = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
        assets = index_assets(manifest, args.manifest.resolve().parent)
        inputs = {args.article.resolve(), args.manifest.resolve()}
        inputs.update(path for _, path in assets.values())
        if args.out.is_symlink() or args.out.resolve() in inputs:
            raise ValueError("choose a separate destination for the article")
        html = render(article, assets)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=args.out.parent) as directory:
            stage = Path(directory) / "article.html"
            stage.write_text(html, encoding="utf-8")
            stage.replace(args.out)
    except (ImportError, OSError, ValueError, RuntimeError) as error:
        parser.error(str(error))
    print(args.out)


if __name__ == "__main__":
    main()
