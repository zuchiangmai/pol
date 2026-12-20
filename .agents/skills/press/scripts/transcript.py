"""Merge local Whisper segments using the exact durations of matching PCM WAV files."""

import argparse
import json
import re
import sys
import wave
from fractions import Fraction
from pathlib import Path


def stamp(seconds):
    hours, remainder = divmod(int(seconds), 3600)
    minutes, seconds = divmod(remainder, 60)
    return f"{hours:02}:{minutes:02}:{seconds:02}"


def pairs(wav_dir, json_dir):
    wavs = {p.stem: p for p in wav_dir.glob("*.wav") if p.is_file()}
    results = {p.stem: p for p in json_dir.glob("*.json") if p.is_file()}
    missing = [f"{s}.wav" for s in results.keys() - wavs.keys()]
    missing.extend(f"{s}.json" for s in wavs.keys() - results.keys())
    if missing:
        raise ValueError("missing files: " + ", ".join(sorted(missing)))
    if not wavs:
        raise ValueError("no matching WAV and JSON files")
    names = list(wavs)
    if len(names) > 1:
        matches = [re.fullmatch(r"(.*?)([0-9]+)", name) for name in names]
        if not all(matches) or len({m[1] for m in matches}) != 1:
            raise ValueError("use one numbered file series, e.g. part-00.wav, part-01.wav")
        ordered = sorted((int(m[2]), m[0]) for m in matches)
        expected = 0 if ordered[0][0] == 0 else 1
        for index, name in ordered:
            if index != expected:
                raise ValueError(f"missing or duplicate part before {name} (expected {expected})")
            expected += 1
        names = [name for _, name in ordered]
    return [(wavs[name], results[name]) for name in names]


def duration(path):
    with wave.open(str(path), "rb") as wav:
        frames = wav.getnframes()
        if not frames or wav.getframerate() <= 0:
            raise ValueError(f"invalid duration in {path.name}")
        wav.setpos(frames - 1)
        if len(wav.readframes(1)) != wav.getnchannels() * wav.getsampwidth():
            raise ValueError(f"truncated WAV file {path.name}")
        return Fraction(frames, wav.getframerate())


def segments(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"), parse_float=Fraction)
    if not isinstance(data, dict) or not isinstance(data.get("segments"), list):
        raise ValueError(f"expected a segments array in {path.name}")
    previous = 0
    for index, item in enumerate(data["segments"]):
        if not isinstance(item, dict) or not isinstance(item.get("text"), str):
            raise ValueError(f"invalid text in {path.name} segment {index}")
        text = " ".join(item["text"].splitlines()).strip()
        if not text:
            continue
        start, end = item.get("start"), item.get("end")
        if (type(start) not in (int, Fraction) or type(end) not in (int, Fraction)
                or not previous <= start < end):
            raise ValueError(f"invalid or unordered times in {path.name} segment {index}")
        previous = start
        yield start, end, text


def merge(args):
    lines = []
    offset = covered = Fraction(0)
    for wav, result in pairs(args.wav_dir, args.json_dir):
        length = duration(wav)
        before = len(lines)
        clipped = skipped = 0
        for start, end, text in segments(result):
            if start >= length:
                skipped += 1
                continue
            if end > length:
                clipped += 1
            absolute = offset + start
            if absolute - covered >= args.gap_seconds:
                print(f"Review gap {stamp(covered)} to {stamp(absolute)}", file=sys.stderr)
            lines.append(f"[{stamp(absolute)}] {text}\n")
            covered = max(covered, offset + min(end, length))
        if clipped or skipped:
            print(f"Review {result.name} past WAV end {stamp(offset + length)} "
                  f"({clipped} ends clipped, {skipped} segments skipped)", file=sys.stderr)
        if before == len(lines):
            print(f"Review {result.name} at {stamp(offset)} (no usable text)", file=sys.stderr)
        offset += length

    expected = args.duration_seconds or offset
    if abs(expected - offset) >= 1:
        print(f"Review recording length {stamp(expected)} vs WAV total {stamp(offset)}",
              file=sys.stderr)
    if max(expected, offset) - covered >= args.gap_seconds:
        print(f"Review tail {stamp(covered)} to {stamp(max(expected, offset))}", file=sys.stderr)
    if not lines:
        raise ValueError("no usable transcript segments")
    return lines


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wav-dir", type=Path, required=True)
    parser.add_argument("--json-dir", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True, help="new UTF-8 text file")
    parser.add_argument("--gap-seconds", type=Fraction, default=30, help="review threshold (30)")
    parser.add_argument("--duration-seconds", type=Fraction, help="full source recording duration")
    args = parser.parse_args()
    if args.gap_seconds <= 0 or (args.duration_seconds is not None and args.duration_seconds <= 0):
        parser.error("durations must be positive")
    try:
        lines = merge(args)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("x", encoding="utf-8", newline="\n") as stream:
            stream.writelines(lines)
    except (ValueError, OSError, wave.Error, EOFError) as error:
        parser.error(str(error) or "incomplete WAV file")
    print(args.out)


if __name__ == "__main__":
    main()
