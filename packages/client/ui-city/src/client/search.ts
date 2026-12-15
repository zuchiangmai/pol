import type { AppCommandBus } from "@pol/contract/app";
import { appId } from "@pol/contract/market";
import { type SearchName, type SwitchApp, searchNames } from "../model.ts";

export type SearchApp = SwitchApp & { readonly name: SearchName };
export interface Match {
  readonly path: string;
  readonly title: string;
  readonly detail?: string;
  readonly at?: number;
  readonly draft?: boolean;
  readonly bot?: string;
  readonly mine?: boolean;
}

export function canSearch(app: SwitchApp, me: string | undefined): app is SearchApp {
  return (
    app.publisher === "pol" &&
    searchNames.some((name) => app.name === name) &&
    app.id === appId("pol", app.name) &&
    (!!me || (app.name !== "post" && app.name !== "demos"))
  );
}

type Row = Record<string, unknown>;
function isRow(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rows(data: Row, key: string): Row[] {
  const values = data[key];
  return Array.isArray(values) ? values.filter(isRow) : [];
}

function field(row: Row, key: string): string {
  const value = row[key];
  return typeof value === "string" ? value.trim() : "";
}

function segment(row: Row, key: string): string {
  const value = field(row, key);
  return value === "." || value === ".." ? "" : encodeURIComponent(value);
}

function excerpt(text: string, query: string): string {
  const start = Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()) - 14);
  const end = start + Math.max(100, query.length + 20);
  return (start ? "…" : "") + text.slice(start, end).replace(/\s+/gu, " ").trim() + (end < text.length ? "…" : "");
}

function timestamp(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const two = (n: number): string => String(n).padStart(2, "0");
  return (minutes >= 60 ? Math.floor(minutes / 60) + ":" : "") + two(minutes % 60) + ":" + two(seconds % 60);
}

function matches(app: SearchApp, query: string, data: Row, me: string | undefined): Match[] {
  const hits: Match[] = [];
  const base = app.path;
  const text = (r: Row): string => excerpt(field(r, "text"), query);
  switch (app.name) {
    case "events":
      for (const r of rows(data, "items")) {
        const slug = segment(r, "slug");
        if (slug && field(r, "title"))
          hits.push({
            path: base + "/" + slug,
            title: field(r, "title"),
            detail: field(r, "place"),
            ...(typeof r.start === "number" ? { at: r.start } : {}),
          });
      }
      break;
    case "who":
      for (const r of rows(data, "matches")) {
        const slug = segment(r, "slug").replace(/^%40/, "@");
        const handle = field(r, "handle");
        if (slug && r.kind === "resident")
          hits.push({ path: base + "/" + slug, title: field(r, "name") || handle || field(r, "did"), detail: handle ? "@" + handle : "" });
      }
      break;
    case "archive":
      for (const r of rows(data, "items")) {
        const code = segment(r, "code");
        if (code)
          hits.push({
            path: base + "/b/" + code,
            title: field(r, "title") || excerpt(field(r, "snippet"), query) || code,
            detail: excerpt(field(r, "snippet") || field(r, "channelTitle"), query),
          });
      }
      for (const r of rows(data, "lines")) {
        const code = segment(r, "code");
        if (code && typeof r.t === "number" && Number.isSafeInteger(r.t) && r.t >= 0) {
          hits.push({ path: base + "/b/" + code + "?t=" + r.t / 1000, title: timestamp(r.t) + " · " + field(r, "title"), detail: text(r) });
        }
      }
      break;
    case "bulletin":
      for (const r of rows(data, "notices")) {
        const id = segment(r, "id");
        if (id && text(r)) hits.push({ path: base + "?notice=" + id, title: text(r), ...(typeof r.at === "number" ? { at: r.at } : {}) });
      }
      break;
    case "post":
      if (!me || data.me !== me) break;
      for (const r of rows(data, "drafts")) {
        const id = segment(r, "id");
        if (id && text(r)) hits.push({ path: base + "?draft=" + id, title: text(r), draft: true });
      }
      for (const r of rows(data, "posted")) {
        const key = segment(r, "key");
        const by = segment(r, "by");
        if (key && by && text(r))
          hits.push({ path: base + "?sent=" + key + "&by=" + by, title: text(r), ...(typeof r.at === "number" ? { at: r.at } : {}) });
      }
      break;
    case "demos":
      for (const r of rows(data, "items")) {
        const key = segment(r, "key");
        const bot = segment(r, "bot");
        if (me && key && bot && text(r))
          hits.push({
            path: base + "?bot=" + bot + "&message=" + key,
            title: text(r),
            bot: field(r, "botName"),
            mine: r.sender === "user",
            ...(typeof r.at === "number" ? { at: r.at } : {}),
          });
      }
  }
  return [...new Map(hits.map((hit) => [hit.path, hit])).values()];
}

export async function searchApp(
  bus: Pick<AppCommandBus, "invoke">,
  app: SearchApp,
  query: string,
  me: string | undefined,
  limit: number,
): Promise<Match[] | undefined> {
  if (!query.trim() || !canSearch(app, me)) return [];
  const command = app.name === "archive" || app.name === "demos" || app.name === "who" ? "search" : "list";
  const args =
    app.name === "archive"
      ? { query, limit, quick: true }
      : app.name === "bulletin"
        ? { search: query, limit }
        : app.name === "who"
          ? { query, kind: "residents", limit }
          : { query, limit };
  const outcome = await bus.invoke(app.id, command, args);
  return outcome.ok && isRow(outcome.data) ? matches(app, query, outcome.data, me) : undefined;
}
