import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { offerPortfolio } from "../src/client/portfolio-frame.ts";
import * as garden from "../src/index.ts";
import type { GardenModel } from "../src/model.ts";
import { type Portfolio, type PortfolioAccess, portfolioOf } from "../src/portfolio.ts";
import { gardenCreditsUnit } from "../src/units.ts";

const city = "did:web:city.example";
const speaker = "did:web:author.example";
const desk = "did:web:desk.example";
const seat = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
const at = Date.UTC(2026, 1, 12);

function event(title: string, by = speaker) {
  return {
    title,
    start: at,
    end: at + 3_600_000,
    place: "Hall",
    about: "",
    agenda: [{ at, title: "Reading", by, who: "Author" }],
  };
}

test("a site gets the visitor view of confirmed credits and follows a claimed seat", () => {
  const device = start(garden, { me: desk, city, residents: [desk, speaker], now: at });
  for (const scope of ["open", "pending", "link", "polis"]) {
    device.seed(desk, {
      type: "ev/event",
      key: scope,
      to: city,
      body: { ...event(scope, seat), ...(scope === "link" || scope === "polis" ? { scope } : {}) },
    });
  }
  const view = { ...device.ctx.city.now(), seatDids: { [seat]: speaker } };
  const unit = gardenCreditsUnit(city);
  const records = device.records().map((r) => (r.header.key === "pending" ? { ...r, pending: true as const } : r));
  const index = checkUnit(unit, records);
  expect(
    index
      .resolve(view)
      .profile(speaker)
      .map((e) => e.name)
      .sort(),
  ).toEqual(["open", "pending", "polis"]);
  const portfolio = portfolioOf(index.publicIndex(view), speaker);
  expect(portfolio.events.map((t) => t.title)).toEqual(["open"]);
  expect(portfolioOf(index.publicIndex(view), seat)).toEqual(portfolio);
  expect(portfolioOf(index.publicIndex(view), desk).events).toEqual([]);
  expect(JSON.stringify(portfolio)).not.toContain("did:");
  expect(portfolioOf(checkUnit(unit, device.records()).publicIndex(view), speaker).events).toHaveLength(2);
  device.dispose();
});

test("an event receives edited articles in place and never exposes materials, related posts or transcripts", async () => {
  const device = start(garden, { me: desk, city, residents: [desk, speaker], now: at, offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  const receive = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const current = () => receive.mock.lastCall?.[0];
  const stop = model.watchPortfolio(speaker, receive);
  const ref = `${desk}~reading`;
  device.seed(desk, { type: "ev/event", key: "reading", to: city, body: event("Field notes") });
  device.seed(desk, { type: "ev/event", key: "other", to: city, body: event("Field notes") });
  for (let i = 0; i < 10; i++) {
    device.seed(desk, {
      type: "arc/item",
      key: `note${i}`,
      to: city,
      body: { kind: "note", title: `Note ${i}`, event: ref, creator: [{ did: speaker }], creditText: "A production credit" },
    });
  }
  device.seed(desk, {
    type: "arc/item",
    key: "loose",
    to: city,
    body: { kind: "note", title: "Independent", creator: [{ did: speaker }] },
  });
  device.seed(desk, { type: "arc/item", key: "upload", to: city, body: { kind: "note", title: "Another author", event: ref } });
  device.seed(desk, {
    type: "arc/deck",
    key: "slides",
    to: city,
    body: {
      title: "Presentation",
      event: ref,
      pages: 2,
      files: [{ cid: "bafy-slides-pdf", type: "application/pdf", size: 200 }],
      creator: [{ did: desk }],
    },
  });
  const first = {
    title: "The letter",
    t: 0,
    slide: 1,
    paragraphs: [{ t: 1, kind: "figure", slide: 2, text: "A photograph", secret: "drop" }],
  };
  for (const [lang, sections] of [
    ["fr", [first]],
    ["it", [{ ...first, title: undefined }]],
  ] as const) {
    const bytes = new TextEncoder().encode(JSON.stringify({ lang, title: "An edited account", secret: "drop", sections }));
    const { cid, size } = await device.ctx.files.put(bytes, "application/json");
    const file = device.files.get(cid);
    if (file) file.state = "sent";
    device.seed(desk, {
      type: "arc/article",
      key: `edition${lang}`,
      to: city,
      body: { deck: `${desk}~slides`, lang, file: cid, size, creator: [{ did: speaker }] },
    });
  }
  const url = "https://news.example/review";
  device.seed(desk, {
    type: "post/note",
    key: "other",
    to: city,
    body: { event: ref, segments: ["Review"], text: "Review", receipts: [{ platform: "web", id: "review", url }] },
  });
  await vi.waitFor(() => expect(current()?.events).toHaveLength(2));
  const linked = () => current()?.events.find((e) => e.articles.length);
  await vi.waitFor(() => expect(linked()?.articles).toHaveLength(1));
  const activity = linked();
  const article = activity?.articles[0];
  const access = receive.mock.lastCall?.[1];
  if (!activity || !article || !access) throw new Error("Missing reading");
  expect(article).toMatchObject({ title: "An edited account", kind: "article", lang: "fr", id: expect.stringMatching(/\?article=fr$/) });
  expect(current()?.articles).toEqual([]);
  expect(JSON.stringify(current())).not.toMatch(
    /did:|creditText|Another author|A production credit|bafy|Independent|Presentation|Review|Note 1|href|~reading|slides/i,
  );
  expect(access.attend(activity.id)).toBe(ref);
  expect(access.attend("event/other-person")).toBeUndefined();
  const content = await access.read(article.id);
  expect(content).toMatchObject({ kind: "article", article: { title: "An edited account" } });
  expect(JSON.stringify(content)).not.toContain("secret");
  expect(await access.read(article.id, 1)).toBeUndefined();
  expect(await access.read(activity.id, 2)).toBeUndefined();
  expect(await access.read(article.id, 2)).toMatchObject({ kind: "document", mime: "application/pdf" });
  device.seed(desk, { type: "ev/event", key: "reading", to: city, at: at + 9000, body: { ...event("Changed"), cancelled: true } });
  await vi.waitFor(() => expect(current()?.events).toHaveLength(1));
  expect(current()?.events[0]?.articles).toEqual([]);
  expect(access.attend(activity.id)).toBeUndefined();
  expect(current()?.articles[0]?.id).toBe(article.id);
  device.seed(desk, {
    type: "arc/article",
    key: "editionfr",
    at: at + 10000,
    to: city,
    body: { deck: `${desk}~slides`, lang: "fr", file: "bafy-no", size: 13, creator: [{ did: desk }] },
  });
  await vi.waitFor(() => expect(current()?.articles).toEqual([]));
  expect(await access.read(article.id)).toBeUndefined();
  stop();
  const calls = receive.mock.calls.length;
  device.seed(desk, { type: "ev/event", key: "another", to: city, body: event("Later") });
  expect(receive).toHaveBeenCalledTimes(calls);
  device.dispose();
});

test("a confirmed edition appears after the file arrives without another record or a page reload", async () => {
  const device = start(garden, { me: desk, city, residents: [desk, speaker], now: at });
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      lang: "en",
      title: "A page",
      sections: [{ title: "A chapter", t: 0, slide: 1, paragraphs: [{ kind: "text", text: "The text", t: 1 }] }],
    }),
  );
  const { cid, size } = await device.ctx.files.put(bytes, "application/json");
  const file = device.files.get(cid);
  if (!file) throw new Error("Missing file");
  file.state = "pending";
  device.seed(desk, { type: "ev/event", key: "launch", to: city, body: event("Release") });
  device.seed(desk, {
    type: "arc/deck",
    key: "pages",
    to: city,
    body: { title: "Deck", event: `${desk}~launch`, pages: 2, files: [{ cid: "bafy-slides-pdf", type: "application/pdf", size: 202 }] },
  });
  device.seed(desk, {
    type: "arc/article",
    key: "en",
    to: city,
    body: { deck: `${desk}~pages`, lang: "en", file: cid, size, creator: [{ did: speaker }] },
  });
  const receive = vi.fn<(page: Portfolio) => void>();
  const stop = device.model<GardenModel>("garden").watchPortfolio(speaker, receive);
  const edition = () => receive.mock.lastCall?.[0].events[0]?.articles;
  await vi.waitFor(() => expect(edition()).toEqual([]));
  file.state = "sent";
  await device.ctx.files.put(bytes, "application/json");
  await vi.waitFor(() => expect(edition()?.[0]?.title).toBe("A page"));
  stop();
  device.dispose();
});

test("only an explicit subscription on the offered port starts the bound author's feed", async () => {
  let site: MessagePort | undefined;
  const frame = {
    postMessage(type: string, _: string, ports: MessagePort[]) {
      expect(type).toBe("garden:portfolio:v1");
      site = ports[0];
    },
  } as unknown as Window;
  const close = vi.fn();
  const page = { events: [], articles: [] };
  const observe = vi.fn((owner: string, emit: (data: Portfolio, access: PortfolioAccess) => void) => {
    expect(owner).toBe(speaker);
    emit(page, { attend: () => undefined, read: async () => undefined });
    return close;
  });
  const disconnect = offerPortfolio(frame, speaker, observe);
  expect(observe).not.toHaveBeenCalled();
  if (!site) throw new Error("Missing site channel");
  const receive = vi.fn();
  site.onmessage = ({ data }) => receive(data);
  site.postMessage({ subscribe: desk });
  site.postMessage("subscribe");
  site.postMessage("subscribe");
  await vi.waitFor(() => expect(receive).toHaveBeenCalledWith(page));
  expect(observe).toHaveBeenCalledTimes(1);
  disconnect();
  expect(close).toHaveBeenCalledOnce();
  site.close();
});
