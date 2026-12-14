export function readRanges(lines: readonly string[]) {
  const ranges: { offset: number; limit: number }[] = [];
  let bytes = 0;
  for (const [i, line] of lines.entries()) {
    const length = Buffer.byteLength(line) + 1;
    let page = ranges.at(-1);
    if (!page || bytes + length > 40 * 1024 || page.limit >= 1600) {
      bytes = 0;
      page = { offset: i + 1, limit: 0 };
      ranges.push(page);
    }
    bytes += length;
    page.limit++;
  }
  return ranges;
}
