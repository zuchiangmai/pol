"""Deterministic structural & surface tell scanner for Press / Sepia Stage-1 review.

Scans a Markdown (.md) or Portable Article JSON (.json) draft and reports candidate
structural and prose clusters with quoted evidence so Stage-1 diagnosis never misses
SLOPSHAPE self-announcing headers, Question? Answer. transitions, bold-colon bullet
walls, connective stacking, or flat sentence-length runs.

Advisory report by default (exit 0); pass --strict to exit 1 when hard structural
tells (self-announcing summary headings) are found.
"""

import argparse
import json
import math
import re
import sys
from pathlib import Path

SELF_ANNOUNCING_H2_RE = re.compile(
    r"^(?:先看结论|核心结论|核心要点|核心干货|一句话总结|省流版|内容摘要|全文总结|总结与展望|结语|小结|"
    r"TL;?DR|Key\s+Takeaways?|Executive\s+Summary|Bottom\s+Line|In\s+Conclusion|Summary)\s*[:：]?$",
    re.I,
)
ACADEMIC_FROM_TO_TITLE_RE = re.compile(r"(?:^|[：:])\s*从.{2,18}到.{2,18}$")
PR_TITLE_RE = re.compile(r"(?:核心干货|深度复盘|六大法则|底层逻辑|全景拆解|Key\s+Takeaways\s+from|A\s+Deep\s+Dive\s+into)", re.I)
SELF_QA_RE = re.compile(
    r"^(?:为什么[^？?\n]{0,24}[？?]|那(?:么)?是不是[^？?\n]{0,30}[？?]|[^。！!\n]{2,28}(?:真的|到底|究竟|会不会)[^？?\n]{0,20}[？?]|"
    r"Why\s+(?:is|does|do|did)\s+[^?\n]{1,40}\?|What\s+does\s+this\s+mean\?)\s*\S",
    re.I,
)
BOLD_COLON_BULLET_RE = re.compile(r"^\s*(?:[-*+]|\d+\.)\s+\*\*[^*\n]{2,40}\*\*\s*[:：]")
ZH_NOT_BUT_RE = re.compile(r"(?:不是|并非)[^。！？\n]{1,40}(?:而是|而在于)")
ZH_DUMMY_VERB_RE = re.compile(r"(?:进行|加以|予以)(?:探讨|讨论|说明|分析|处理|研究|校准|拆解|梳理|解读)")
ZH_FORMULA_RE = re.compile(r"(?:综上所述|总而言之|值得一提的是|值得注意的是|不言而喻)")
ZH_CONNECTIVE_OPENER_RE = re.compile(r"^(?:此外|与此同时|另一方面|不仅如此|由此可见)[，,]")
NON_CODE_BACKTICK_RE = re.compile(r"`(?:N\s*=\s*[\d,]+|[A-Z]{2,6}(?:-\d{1,3})?|\d+(?:\.\d+)?\s*(?:mg|g|mcg|IU|ng/ml|%|h|ms|nm))`")
SENTENCE_SPLIT_RE = re.compile(r"[。！？!?]+|(?<!\d)\.+|\.+(?!\d)")


def extract_document(path: Path):
    raw = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() == ".json":
        doc = json.loads(raw)
        h1 = [doc.get("title", "")] if doc.get("title") else []
        h2 = [b.get("text", "") for b in doc.get("blocks", []) if b.get("type") == "h2"]
        paras = [b.get("text", "") for b in doc.get("blocks", []) if b.get("type") == "p"]
        raw_lines = paras
        return h1, h2, paras, raw_lines

    lines = raw.splitlines()
    h1, h2, paras = [], [], []
    fence = None
    buf = []

    def flush():
        if buf:
            paras.append(" ".join(s.strip() for s in buf if s.strip()))
            buf.clear()

    for line in lines:
        mf = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if mf:
            flush()
            marker, rest = mf.group(1), mf.group(2)
            if fence is None:
                fence = marker
            elif marker[0] == fence[0] and len(marker) >= len(fence) and not rest.strip():
                fence = None
            continue
        if fence is not None:
            continue
        s = line.strip()
        if not s:
            flush()
            continue
        if s.startswith("# ") and not s.startswith("## "):
            flush()
            h1.append(s[2:].strip())
        elif s.startswith("## ") and not s.startswith("### "):
            flush()
            h2.append(s[3:].strip())
        elif s.startswith((">", "![", "|", "*本文", "_本文")):
            flush()
        elif re.match(r"^\s*(?:[-*+]|\d+\.)\s+", line):
            flush()
            paras.append(s)
        else:
            buf.append(s)
    flush()
    return h1, h2, paras, lines


def scan(path: Path):
    h1, h2, paras, lines = extract_document(path)
    hard_findings = []
    advisories = []

    for title in h1:
        if ACADEMIC_FROM_TO_TITLE_RE.search(title):
            advisories.append(f"[title:from-to-formula] Academic '从A到B' title shape -> \"{title}\"")
        if PR_TITLE_RE.search(title):
            hard_findings.append(f"[title:pr-wrapper] PR/slogan wrapper in title -> \"{title}\"")

    for heading in h2:
        if SELF_ANNOUNCING_H2_RE.match(heading.strip()):
            hard_findings.append(f"[structure:self-announcing-h2] SLOPSHAPE summary heading -> \"## {heading}\"")

    for p in paras:
        m = SELF_QA_RE.search(p)
        if m:
            advisories.append(f"[discourse:self-answered-qa] Same-paragraph Question? Answer. -> \"{p[:72]}...\"")

    run = 0
    sample_bullet = ""
    for line in lines:
        if BOLD_COLON_BULLET_RE.match(line):
            run += 1
            if run == 1:
                sample_bullet = line.strip()[:64]
            if run == 3:
                advisories.append(f"[structure:bold-colon-wall] >=3 consecutive '**bold**:' bullets starting at -> \"{sample_bullet}\"")
        elif line.strip():
            run = 0

    full_prose = "\n".join(paras)

    not_but_hits = ZH_NOT_BUT_RE.findall(full_prose)
    if len(not_but_hits) >= 3:
        advisories.append(f"[style:not-x-but-y-cluster] {len(not_but_hits)} '不是/并非…而是' frames (human baseline <=1-2) -> e.g. \"{not_but_hits[0]}\"")

    tanyan_count = full_prose.count("坦言")
    if tanyan_count >= 2:
        advisories.append(f"[style:tanyan-cluster] '坦言' appears {tanyan_count} times")

    dummy_hits = ZH_DUMMY_VERB_RE.findall(full_prose)
    if dummy_hits:
        advisories.append(f"[style:dummy-verbs] Disyllabic padding verbs ({len(dummy_hits)}) -> {', '.join(sorted(set(dummy_hits)))}")

    formula_hits = ZH_FORMULA_RE.findall(full_prose)
    if formula_hits:
        advisories.append(f"[style:formula-phrases] Formula phrases ({len(formula_hits)}) -> {', '.join(sorted(set(formula_hits)))}")

    conn_openers = [p[:28] for p in paras if ZH_CONNECTIVE_OPENER_RE.search(p)]
    if len(conn_openers) >= 2:
        advisories.append(f"[discourse:connective-openers] {len(conn_openers)} paragraphs open on connectives -> {', '.join(conn_openers[:3])}")

    bt_hits = NON_CODE_BACKTICK_RE.findall(full_prose)
    if bt_hits:
        advisories.append(f"[style:non-code-backticks] Non-code terms wrapped in backticks -> {', '.join(bt_hits[:5])}")

    sent_lengths = []
    for p in paras:
        if re.match(r"^(?:[-*+]|\d+\.)\s+", p):
            continue
        for s in SENTENCE_SPLIT_RE.split(p):
            s_clean = s.replace("**", "").strip()
            if len(s_clean) >= 4:
                sent_lengths.append(len(s_clean))

    flat_runs = 0
    for idx in range(len(sent_lengths) - 2):
        a, b, c = sent_lengths[idx], sent_lengths[idx + 1], sent_lengths[idx + 2]
        if max(a, b, c) - min(a, b, c) <= 4:
            flat_runs += 1
    sd = 0.0
    if len(sent_lengths) >= 4:
        mean = sum(sent_lengths) / len(sent_lengths)
        sd = math.sqrt(sum((x - mean) ** 2 for x in sent_lengths) / len(sent_lengths))
        if sd < 11.0:
            advisories.append(f"[rhythm:low-dispersion] Sentence-length SD is flat ({sd:.1f} chars across {len(sent_lengths)} sentences)")
    if flat_runs >= 3:
        advisories.append(f"[rhythm:equal-length-runs] {flat_runs} runs of 3+ near-equal-length adjacent sentences")

    return hard_findings, advisories, len(sent_lengths), sd


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("article", type=Path, help="Markdown (.md) or Portable JSON (.json) draft to scan")
    parser.add_argument("--strict", action="store_true", help="Exit 1 if hard structural tells are found")
    args = parser.parse_args()

    hard, adv, n_sent, sd = scan(args.article)
    print(f"PRESS / SEPIA TELL SCAN — {args.article.name} ({n_sent} prose sentences, length SD={sd:.1f} chars)")
    if not hard and not adv:
        print("CLEAN: 0 hard structural tells, 0 cluster advisories.")
        return
    for item in hard:
        print(f"HARD: {item}")
    for item in adv:
        print(f"ADVISORY: {item}")
    if args.strict and hard:
        sys.exit(1)


if __name__ == "__main__":
    main()
