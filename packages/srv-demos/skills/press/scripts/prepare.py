"""Build a private, portable index of lecture sources without modifying them."""

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path
from zipfile import BadZipFile, ZipFile

PHOTO_TYPES = {".png", ".jpg", ".jpeg", ".webp", ".tif", ".tiff", ".heif", ".heic"}
LANDSCAPE_SLIDE_RATIO = 1.25
OFFICE_SETTINGS = """<oor:items xmlns:oor="http://openoffice.org/2001/registry">
<item oor:path="/org.openoffice.Office.Common/Security/Scripting">
<prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
<prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>
</item></oor:items>"""


def source_info(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return {"source": path.name, "sha256": digest.hexdigest()}


def check_presentation(path):
    with ZipFile(path) as archive:
        names = archive.namelist()
        if any("vba" in name.lower() or "/activex/" in name.lower() for name in names):
            raise ValueError("PPTX contains macros or active content. Use an exported PDF.")
        if not {"[Content_Types].xml", "ppt/presentation.xml"}.issubset(names):
            raise ValueError("invalid PPTX package")
        types = archive.read("[Content_Types].xml").lower()
        if b"macroenabled" in types or b"vbaproject" in types:
            raise ValueError("macro-enabled PPTX is not supported. Use an exported PDF.")
        for name in names:
            if name.endswith(".rels"):
                for relation in ET.fromstring(archive.read(name)):
                    if (relation.get("TargetMode") == "External"
                            and not relation.get("Type", "").endswith("/hyperlink")):
                        raise ValueError("PPTX links to external media. Use an exported PDF.")
        document = ET.fromstring(archive.read("ppt/presentation.xml"))
        return len(document.findall("{*}sldIdLst/{*}sldId"))


def convert_presentation(source, scratch):
    deck = scratch / "source.pptx"
    shutil.copyfile(source, deck)
    expected = check_presentation(deck)
    office = shutil.which("soffice") or shutil.which("libreoffice")
    if not office:
        raise ValueError("install LibreOffice and put soffice on PATH, or use a PDF")
    profile = scratch / "profile"
    (profile / "user").mkdir(parents=True)
    (profile / "user/registrymodifications.xcu").write_text(OFFICE_SETTINGS, encoding="utf-8")
    env = os.environ.copy()
    if sys.platform == "darwin" and not env.get("FONTCONFIG_FILE"):
        fonts = scratch / "fonts.conf"
        fonts.write_text(
            '<fontconfig><dir>/System/Library/Fonts</dir><dir>/Library/Fonts</dir>'
            '<dir>~/Library/Fonts</dir><cachedir prefix="relative">cache</cachedir></fontconfig>',
            encoding="utf-8",
        )
        env["FONTCONFIG_FILE"] = str(fonts)
        env["XDG_CACHE_HOME"] = str(scratch / "cache")
    subprocess.run([
        office, "-env:UserInstallation=" + profile.as_uri(), "--headless",
        "--norestore", "--convert-to",
        'pdf:impress_pdf_Export:{"ExportHiddenSlides":{"type":"boolean","value":"true"}}',
        "--outdir", str(scratch), str(deck),
    ], check=True, capture_output=True, timeout=300, env=env, cwd=scratch)
    result = deck.with_suffix(".pdf")
    if not result.is_file():
        raise ValueError("LibreOffice could not convert the deck. Export a PDF manually.")
    return result, expected


def render_slides(source, out, scratch):
    if source.suffix.lower() == ".pptx":
        source, expected = convert_presentation(source, scratch)
    elif source.suffix.lower() == ".pdf":
        expected = None
    else:
        raise ValueError("deck must be a PDF or PPTX")
    import pypdfium2 as pdfium

    (out / "slides").mkdir()
    ratios = []
    try:
        document = pdfium.PdfDocument(str(source))
        try:
            if not len(document) or (expected is not None and expected != len(document)):
                raise ValueError("missing slides after conversion. Check the deck or export a PDF.")
            for index in range(len(document)):
                page = document[index]
                width, height = page.get_size()
                if height > 0:
                    ratios.append(width / height)
                identifier = f"slide-{index + 1:03}"
                path = f"slides/{identifier}.png"
                text = page.get_textpage().get_text_bounded().replace("\r\n", "\n").strip()
                bitmap = page.render(scale=1920 / max(width, height))
                bitmap.to_pil().save(out / path)
                bitmap.close()
                page.close()
                yield {"id": identifier, "kind": "slide", "path": path,
                       "slide": index + 1, "text": text}, ratios
        finally:
            document.close()
    except pdfium.PdfiumError as error:
        raise ValueError(f"could not process PDF ({error})") from error


def prepare_photos(directory, out):
    from PIL import Image, ImageOps

    files = sorted((p for p in directory.iterdir()
                    if p.is_file() and not p.is_symlink() and not p.name.startswith(".")
                    and p.suffix.lower() in PHOTO_TYPES),
                   key=lambda p: (p.name.casefold(), p.name))
    if not files:
        raise ValueError("photos directory contains no supported images")
    if any(path.suffix.lower() in {".heic", ".heif"} for path in files):
        import pillow_heif
        pillow_heif.register_heif_opener()

    (out / "photos").mkdir()
    for number, source in enumerate(files, 1):
        identifier = f"photo-{number:03}"
        with Image.open(source) as raw:
            photo = ImageOps.exif_transpose(raw)
            transparent = "A" in photo.getbands() or "transparency" in photo.info
            photo = photo.convert("RGBA" if transparent else "RGB")
            photo.info.clear()
            path = f"photos/{identifier}" + (".png" if transparent else ".jpg")
            photo.save(out / path, quality=95)
        yield {"id": identifier, "kind": "photo", "path": path, **source_info(source)}


def contact_sheets(assets, out):
    from PIL import Image, ImageDraw

    (out / "contacts").mkdir(exist_ok=True)
    for start in range(0, len(assets), 12):
        group = assets[start:start + 12]
        sheet = Image.new("RGB", (1080, 240 * math.ceil(len(group) / 3)), "white")
        draw = ImageDraw.Draw(sheet)
        for index, asset in enumerate(group):
            x, y = index % 3 * 360, index // 3 * 240
            with Image.open(out / asset["path"]) as img:
                img.thumbnail((344, 204))
                point = (x + (360 - img.width) // 2, y + (216 - img.height) // 2)
                sheet.paste(img, point, img if img.mode == "RGBA" else None)
            draw.text((x + 8, y + 218), asset["id"], fill="black")
        path = f"contacts/{group[0]['kind']}s-{start // 12 + 1:03}.jpg"
        sheet.save(out / path, quality=91)
        yield path


def duration(path):
    result = subprocess.run([
        "ffprobe", "-v", "error", "-protocol_whitelist", "file",
        "-select_streams", "a:0", "-show_entries", "stream=index:format=duration",
        "-of", "json", str(path.resolve()),
    ], check=True, capture_output=True, timeout=90)
    info = json.loads(result.stdout)
    seconds = float(info.get("format", {}).get("duration", 0))
    if not info.get("streams") or not math.isfinite(seconds) or seconds <= 0:
        raise ValueError("recording has no audio stream with a known duration")
    return seconds


def prepare(args, out, scratch):
    assets, sheets = [], []
    manifest = {"assets": assets, "contact_sheets": sheets}
    if args.transcript:
        transcript = args.transcript.read_bytes()
        try:
            text = transcript.decode("utf-8-sig")
        except UnicodeError as error:
            raise ValueError("transcript must be UTF-8") from error
        if not text.strip() or "\0" in text:
            raise ValueError("transcript must contain readable text")
        (out / "transcript.txt").write_bytes(transcript)
        manifest["transcript"] = {**source_info(args.transcript), "path": "transcript.txt"}
    if args.audio:
        manifest["audio"] = {**source_info(args.audio), "duration_seconds": duration(args.audio)}
    if args.deck:
        rendered = list(render_slides(args.deck, out, scratch))
        slides = [item for item, _ in rendered]
        ratios = sorted(rendered[-1][1]) if rendered and rendered[-1][1] else []
        median_ratio = round(ratios[len(ratios) // 2], 3) if ratios else 0.0
        assets.extend(slides)
        sheets.extend(contact_sheets(slides, out))
        manifest["deck"] = {
            **source_info(args.deck),
            "pages": len(slides),
            "aspect_ratio": median_ratio,
            "landscape": median_ratio >= LANDSCAPE_SLIDE_RATIO,
        }
    if args.photos:
        photos = list(prepare_photos(args.photos, out))
        assets.extend(photos)
        sheets.extend(contact_sheets(photos, out))
    (out / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--deck", type=Path, help="PDF or PPTX")
    parser.add_argument("--photos", type=Path, help="directory of original photographs")
    parser.add_argument("--audio", type=Path, help="local recording")
    parser.add_argument("--transcript", type=Path, help="UTF-8 plain text or Markdown")
    parser.add_argument("--out", type=Path, required=True, help="new or empty directory")
    args = parser.parse_args()
    if not any((args.deck, args.photos, args.audio, args.transcript)):
        parser.error("supply at least one input")
    out = args.out.absolute()
    try:
        if out.is_symlink() or out.exists() and (not out.is_dir() or any(out.iterdir())):
            parser.error("output directory must be new or empty")
        out.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
            scratch = Path(tmp)
            stage = scratch / "prepared"
            stage.mkdir(mode=0o700)
            prepare(args, stage, scratch)
            stage.replace(out)
    except subprocess.CalledProcessError as error:
        parser.error(f"{error.cmd[0]} failed. Check the input format and permissions.")
    except (OSError, ValueError, ImportError, BadZipFile, ET.ParseError,
            subprocess.TimeoutExpired) as error:
        parser.error(str(error))
    print(out / "manifest.json")


if __name__ == "__main__":
    main()
