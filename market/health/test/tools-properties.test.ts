import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createToolbox, type ToolDb } from "../src/client/lib/ai/tools.ts";

const ZONES = [
  "America/New_York",
  "America/Los_Angeles",
  "Europe/Berlin",
  "Europe/London",
  "Australia/Sydney",
  "Australia/Lord_Howe",
  "Asia/Shanghai",
];

const MIDNIGHT_CHANGES = ["America/Havana", "America/Santiago", "Africa/Cairo", "Asia/Beirut"];

const pad = (n: number) => String(n).padStart(2, "0");
const dayOf = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

const wallClock = (ms: number, timeZone: string): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(ms);
  const at = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${at("year")}-${at("month")}-${at("day")} ${at("hour")}:${at("minute")}:${at("second")}`;
};

async function inZone<T>(zone: string, run: () => Promise<T>): Promise<T> {
  const before = process.env.TZ;
  process.env.TZ = zone;
  try {
    return await run();
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
}

describe("the days a health query asks for, over generated months and time zones", () => {
  it("asks for each day from its local midnight to the next local midnight, clock changes included (fix 0a32c0e56)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ZONES),
        fc.integer({ min: 2000, max: 2035 }),
        fc.integer({ min: 1, max: 12 }),
        async (zone, year, month) => {
          const asked: { from: number; to: number }[] = [];
          const db: ToolDb = {
            searchMetrics: async () => [],
            aiFindMetrics: async () => [{ code: "loinc:15074-8", name: "Blood Glucose", unit: "mmol/L", n: 2 }],
            aiObservations: async (a) => {
              asked.push(a);
              return [];
            },
            aiSearchReports: async () => [],
            aiReadReport: async () => null,
            aiListReports: async () => [],
            roomSeries: async () => [],
            libSearch: async () => [],
            libUsable: async () => false,
            libRead: async () => null,
          };
          const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
          await inZone(zone, async () => {
            const box = createToolbox(
              db,
              () => Date.UTC(2036, 0, 1),
              async () => [],
            );
            for (let d = 1; d <= days; d++) {
              const day = dayOf(year, month, d);
              await box.run("query_health_indicators", JSON.stringify({ keywords: ["glucose"], from: day, to: day }));
            }
          });
          expect(asked).toHaveLength(days);
          asked.forEach((a, i) => {
            const next = new Date(Date.UTC(year, month - 1, i + 2));
            expect(wallClock(a.from, zone)).toBe(`${dayOf(year, month, i + 1)} 00:00:00`);
            expect(wallClock(a.to, zone)).toBe(`${dayOf(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate())} 00:00:00`);
            if (i > 0) expect(a.from).toBe(asked[i - 1]?.to);
          });
        },
      ),
      { numRuns: 80 },
    );
  });

  it("names the window by its first and last local days, on 23-hour and 25-hour days and where the clock changes at midnight", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...ZONES, ...MIDNIGHT_CHANGES),
        fc.integer({ min: 2000, max: 2035 }),
        fc.integer({ min: 1, max: 12 }),
        async (zone, year, month) => {
          const db: ToolDb = {
            searchMetrics: async () => [],
            aiFindMetrics: async () => [{ code: "loinc:15074-8", name: "Blood Glucose", unit: "mmol/L", n: 2 }],
            aiObservations: async () => [],
            aiSearchReports: async () => [],
            aiReadReport: async () => null,
            aiListReports: async () => [],
            roomSeries: async () => [],
            libSearch: async () => [],
            libUsable: async () => false,
            libRead: async () => null,
          };
          const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
          const first = dayOf(year, month, 1);
          const said: string[][] = [];
          await inZone(zone, async () => {
            const box = createToolbox(
              db,
              () => Date.UTC(2036, 0, 1),
              async () => [],
            );
            const label = async (range: { from?: string; to?: string }) =>
              (await box.run("query_health_indicators", JSON.stringify({ keywords: ["glucose"], ...range }))).text.split("\n")[0] ?? "";
            for (let d = 1; d <= days; d++) {
              const day = dayOf(year, month, d);
              said.push([await label({ from: first, to: day }), await label({ to: day }), await label({ from: day })]);
            }
          });
          expect(said).toEqual(
            Array.from({ length: days }, (_, i) => {
              const day = dayOf(year, month, i + 1);
              return [
                `Window: ${first} to ${day}, inclusive.`,
                `Window: the first record to ${day}, inclusive.`,
                `Window: ${day} to today, inclusive.`,
              ];
            }),
          );
        },
      ),
      { numRuns: 80 },
    );
  });
});
