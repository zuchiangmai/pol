import { expect, test } from "vitest";
import { qrFigure, RenderError } from "../src/view.ts";

const LOGIN_URL =
  "https://zuchiangmai.com/.well-known/zu-relay/0123456789abcdef0123456789abcdef#BBKar9xLmN2pQvW8zYtR4jHs6fGd3kPc1vBn7mXq5wZa9eUi2oPl8yTr4vCx6nMq1sKd7fGh3jKl9pQw2eRt5yU";

test("qrFigure embeds an ISO 4-module quiet zone and merges horizontal runs", () => {
  const fig = qrFigure(LOGIN_URL);
  expect(fig.size).toBe(57);
  expect(fig.path).toContain("M4 4h7v1h-7z");

  const runs = [...fig.path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\3z/g)].map((m) => ({
    x: Number(m[1]),
    y: Number(m[2]),
    w: Number(m[3]),
  }));
  expect(runs.length).toBeGreaterThan(0);

  for (const r of runs) {
    expect(r.x).toBeGreaterThanOrEqual(4);
    expect(r.x + r.w).toBeLessThanOrEqual(fig.size - 4);
    expect(r.y).toBeGreaterThanOrEqual(4);
    expect(r.y).toBeLessThan(fig.size - 4);
  }

  for (let i = 1; i < runs.length; i++) {
    const prev = runs[i - 1] as { x: number; y: number; w: number };
    const curr = runs[i] as { x: number; y: number; w: number };
    if (prev.y === curr.y) {
      expect(curr.x).toBeGreaterThan(prev.x + prev.w);
    }
  }

  expect(() => qrFigure("x".repeat(8000))).toThrow(RenderError);
});
