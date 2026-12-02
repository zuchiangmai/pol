import type { LivePackFile, LivePackQuote, LivePackView, LiveReportBody } from "@pol/app-kit";
import type { BlobRef } from "@pol/zu";
import type { LiveEvent, Thought, ViewDoc } from "./model.ts";
import { agreed, byTime, place, resolveThoughts, seatOrder, thoughtIds, thoughtsOf } from "./place.ts";

const SMALL_ROOM_MIN = 8;

const byRank = (a: Thought, b: Thought): number => b.ups - a.ups || a.at - b.at || (a.id < b.id ? -1 : 1);

/** Compiles an event's thoughts and moderator summary into a deterministic `LivePackFile`. */
export function buildLivePack(e: LiveEvent, thoughts: readonly Thought[], view: ViewDoc | null, archivedAt: number): LivePackFile {
  const open = thoughts.filter((x) => x.state === "open");
  const sortedQuotes: LivePackQuote[] = [...open].sort(byTime).map((x) => ({
    id: x.id,
    by: x.anon ? "" : x.by,
    at: x.at,
    text: x.text,
    ups: x.ups,
    ...(x.re === undefined ? {} : { re: x.re }),
    ...(x.mark === undefined ? {} : { mark: x.mark }),
    ...(x.dupOf === undefined ? {} : { dupOf: x.dupOf }),
    ...(x.anon ? { anon: true } : {}),
  }));

  const placed = place(thoughts, view, { here: e.here });
  const split = placed.total >= SMALL_ROOM_MIN && view !== null && view.views.length > 0;
  const agree = split ? agreed(thoughts, view, placed.of) : null;
  const sizeById = new Map(placed.views.map((v) => [v.id, v.n]));

  const views: LivePackView[] = split
    ? seatOrder(view.views).map((v) => {
        const raw = thoughtsOf(thoughts, v).map((q) => q.id);
        const deduped = agree && raw.length > 1 ? raw.filter((id) => id !== agree.id) : raw;
        return {
          id: v.id,
          slot: v.slot,
          name: v.name,
          n: sizeById.get(v.id) ?? 0,
          say: v.say,
          quoteIds: deduped,
        };
      })
    : [];

  const claimed = new Set(views.flatMap((v) => v.quoteIds));
  if (agree) claimed.add(agree.id);

  const off = thoughtIds(resolveThoughts(thoughts), view?.off ?? []);
  const looseIds = [...open]
    .filter((q) => !claimed.has(q.id) && q.mark === undefined && !off.has(q.id))
    .sort(byRank)
    .map((q) => q.id);

  return {
    v: 1,
    event: {
      id: e.id,
      title: e.title,
      start: e.start,
      end: e.end,
      ...(e.tz ? { tz: e.tz } : {}),
      ...(e.place ? { place: e.place } : {}),
    },
    archivedAt,
    people: placed.total,
    says: open.length,
    undecided: split ? placed.undecided : placed.total,
    ...(agree ? { agreeId: agree.id } : {}),
    views,
    looseIds,
    quotes: sortedQuotes,
  };
}

/** Builds a `LiveReportBody` from a compiled pack and its stored CID blob reference. */
export function reportBodyFromPack(
  pack: LivePackFile,
  title: string,
  about: string,
  stored: { readonly cid: string; readonly size: number; readonly ref: BlobRef },
): LiveReportBody {
  const agreeQuote = pack.agreeId ? pack.quotes.find((q) => q.id === pack.agreeId) : undefined;
  const cleanTitle = title.trim().slice(0, 120) || "现场讨论";
  const trimmedAbout = about.trim().slice(0, 1000);
  const views = pack.views.map((v) => ({
    id: v.id,
    slot: v.slot,
    name: v.name,
    n: v.n,
    ...(v.say ? { say: v.say } : {}),
  }));

  return {
    event: pack.event.id,
    title: cleanTitle,
    ...(trimmedAbout ? { about: trimmedAbout } : {}),
    archivedAt: pack.archivedAt,
    people: pack.people,
    says: pack.says,
    ...(pack.undecided > 0 ? { undecided: pack.undecided } : {}),
    ...(agreeQuote ? { agree: agreeQuote.text.slice(0, 600) } : {}),
    ...(views.length > 0 ? { views } : {}),
    pack: {
      file: stored.cid,
      size: stored.size,
      blob: stored.ref,
    },
  };
}

/** Builds a prompt asking `svc.ai` for a concise one-sentence Archive description grounded in the room's pack. */
export function aboutPrompt(eventTitle: string, pack: LivePackFile): { readonly role: string; readonly content: string }[] {
  const quotesById = new Map(pack.quotes.map((q) => [q.id, q]));
  const lines = [`活动：${eventTitle || "未命名"}`, `参与：${pack.people} 人，${pack.says} 条想法`];
  if (pack.agreeId) {
    const q = quotesById.get(pack.agreeId);
    if (q) lines.push(`共识：${q.text}`);
  }
  for (const v of pack.views) {
    lines.push(`观点（${v.n}人）${v.name}：${v.say}`);
  }
  for (const id of pack.looseIds.slice(0, 8)) {
    const q = quotesById.get(id);
    if (q) lines.push(`想法：${q.text}`);
  }
  return [
    {
      role: "system",
      content:
        "你为活动档案馆写一句简短平实的说明（不超过 80 字，一段话，不换行，不加引号，不喊口号），交代本场围绕什么展开讨论、主要共识或观点分歧是什么。语言跟随输入内容。",
    },
    { role: "user", content: lines.join("\n") },
  ];
}

/** Normalizes a single-line description returned by `svc.ai`. */
export function cleanAbout(raw: string): string {
  const first =
    raw
      .trim()
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find((s) => s !== "") ?? "";
  return first
    .replace(/^["'「『“”]+|["'」』“”]+$/g, "")
    .trim()
    .slice(0, 200);
}

/** Encodes the pack with its reply and moderation metadata. */
export function livePackBytes(pack: LivePackFile): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(pack));
}
