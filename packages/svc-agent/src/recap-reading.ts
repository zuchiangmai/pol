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

export function sessionBytes(packet: Record<string, unknown>) {
  const lines = JSON.stringify(packet, null, 2).split("\n");
  const ranges = readRanges(lines);
  if (ranges.length > 1) lines[0] = `{"readRanges":${JSON.stringify(ranges)},`;
  return Buffer.from(lines.join("\n"));
}
