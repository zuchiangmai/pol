// The one set of made-up data 布告栏's screens are drawn with, before the view
// was rewritten (V0.2's view, packages/ui/src/views/bulletin) and after
// (src/client): each screen's HTML is kept in this folder, and the rewritten
// view must draw the same. Times are UTC; the tests that draw these run with
// TZ=UTC and the source words (zh-Hans).

export const CITY = { id: "did:zu:city", name: "测试城" } as const;

/** The viewer's day. */
export const FROM = Date.UTC(2026, 10, 18);
export const TO = FROM + 86_400_000;

export const ADA = "did:zu:adaadaadaadaadaada";
export const ME = "did:zu:mememememememememe";
export const OLD = "did:zu:oldoldoldoldoldold";

/** Names the device knows; anyone else is called by the end of their DID. */
export const NAMES: Readonly<Record<string, string>> = { [ADA]: "阿达" };

export const RESIDENTS = 12;

export const EVENTS = [
  { id: "e~far", start: FROM + 9.5 * 3_600_000, title: "读书会", tz: "Asia/Shanghai" },
  { id: "e~on", start: FROM - 3_600_000, title: "通宵黑客松", tz: "UTC" },
  { id: "e~plain", start: FROM + 14 * 3_600_000, title: "" },
] as const;

export const PROGRAMS = [
  { id: "p1", title: "冬季驻留", from: FROM, to: FROM + 30 * 86_400_000, until: FROM + 7 * 86_400_000, seats: 3 },
] as const;

export const NOTICES = [
  { id: `${ME}~2`, by: ME, at: FROM + 5 * 3_600_000, body: { text: "明天集市照常" }, pending: true },
  { id: `${ADA}~1`, by: ADA, at: FROM + 4 * 3_600_000, body: { text: "周五停水\n上午九点到十二点。" }, pending: false },
  { id: `${OLD}~0`, by: OLD, at: FROM - 40 * 86_400_000, body: { text: "旧版的告示" }, pending: false, archived: true },
] as const;

/** New residents today. */
export const JOINED = 2;
