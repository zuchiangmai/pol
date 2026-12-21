import { archiveCreatorKey, checkUnit, recapBlockId, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { offerPortfolio, PLOT_SANDBOX } from "../src/client/portfolio-frame.ts";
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
  expect(current()?.articles).toEqual([]);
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

test("talk compilations attach to the speaker's event with only public speaker credits and never mix into original articles", async () => {
  const compiler = "did:web:compiler.example";
  const guest = "did:web:guest.example";
  const device = start(garden, {
    me: desk,
    city,
    residents: [desk, speaker, compiler, guest],
    now: at,
    offline: true,
    hangHost: true,
  });
  const model = device.model<GardenModel>("garden");
  const putManuscript = async (lang: string, title: string) => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        lang,
        title,
        sections: [{ title: "One", t: 0, slide: 1, paragraphs: [{ kind: "text", text: "Body", t: 1 }] }],
      }),
    );
    const { cid, size } = await device.ctx.files.put(bytes, "application/json");
    const file = device.files.get(cid);
    if (file) file.state = "sent";
    return { cid, size };
  };

  device.seed(desk, { type: "ev/event", key: "solo", to: city, body: event("Solo Talk", speaker) });
  device.seed(desk, {
    type: "arc/deck",
    key: "solo-deck",
    to: city,
    body: {
      title: "Solo Deck",
      event: `${desk}~solo`,
      pages: 1,
      files: [{ cid: "bafy-solo", type: "application/pdf", size: 120 }],
    },
  });
  const compiled = await putManuscript("zh-Hans", "公开分享整理稿");
  device.seed(desk, {
    type: "arc/article",
    key: "solo-compiled",
    to: city,
    body: {
      deck: `${desk}~solo-deck`,
      lang: "zh-Hans",
      file: compiled.cid,
      size: compiled.size,
      creator: [{ did: compiler, name: "Bob", roleName: "整理" }],
      creditText: "整理自现场公开分享",
    },
  });

  const bobEssay = await putManuscript("en", "Bob Original Essay");
  device.seed(compiler, {
    type: "arc/article",
    key: "bob-essay",
    to: city,
    body: {
      kind: "article",
      title: "Bob Original Essay",
      lang: "en",
      file: bobEssay.cid,
      size: bobEssay.size,
      creator: [{ did: compiler, name: "Bob", roleName: "Author" }],
    },
  });

  device.seed(desk, {
    type: "ev/event",
    key: "panel",
    to: city,
    body: {
      title: "Multi Speaker Forum",
      start: at + 1000,
      end: at + 3_601_000,
      place: "Hall",
      about: "",
      agenda: [
        { at: at + 1000, title: "Part A", by: speaker, who: "Alice" },
        { at: at + 2000, title: "Part B", by: guest, who: "Carol" },
      ],
    },
  });
  device.seed(desk, {
    type: "arc/deck",
    key: "carol-deck",
    to: city,
    body: {
      title: "Carol Slides",
      event: `${desk}~panel`,
      pages: 1,
      files: [{ cid: "bafy-carol", type: "application/pdf", size: 120 }],
      creator: [{ did: guest, name: "Carol" }],
    },
  });
  const carolArt = await putManuscript("en", "Carol Own Article");
  device.seed(desk, {
    type: "arc/article",
    key: "carol-art",
    to: city,
    body: {
      deck: `${desk}~carol-deck`,
      lang: "en",
      file: carolArt.cid,
      size: carolArt.size,
      creator: [{ did: guest, name: "Carol" }],
    },
  });
  device.seed(desk, {
    type: "arc/deck",
    key: "alice-panel-deck",
    to: city,
    body: {
      title: "Alice Panel Slides",
      event: `${desk}~panel`,
      pages: 1,
      files: [{ cid: "bafy-alice-panel", type: "application/pdf", size: 120 }],
    },
  });
  const alicePanel = await putManuscript("zh-Hans", "Alice 论坛发言整理稿");
  device.seed(desk, {
    type: "arc/article",
    key: "alice-panel-compiled",
    to: city,
    body: {
      deck: `${desk}~alice-panel-deck`,
      lang: "zh-Hans",
      file: alicePanel.cid,
      size: alicePanel.size,
      creator: [
        { did: speaker, name: "Alice", roleName: "主讲人" },
        { did: compiler, name: "Bob", roleName: "整理" },
      ],
    },
  });

  const speakerFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const compilerFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const guestFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const stopSpeaker = model.watchPortfolio(speaker, speakerFeed);
  const stopCompiler = model.watchPortfolio(compiler, compilerFeed);
  const stopGuest = model.watchPortfolio(guest, guestFeed);

  await vi.waitFor(() => {
    const p = speakerFeed.mock.lastCall?.[0];
    expect(p?.events.find((e) => e.title === "Solo Talk")?.articles).toHaveLength(1);
    expect(p?.events.find((e) => e.title === "Multi Speaker Forum")?.articles).toHaveLength(1);
  });
  const speakerPortfolio = speakerFeed.mock.lastCall?.[0];
  const speakerAccess = speakerFeed.mock.lastCall?.[1];
  if (!speakerPortfolio || !speakerAccess) throw new Error("Missing speaker portfolio");
  expect(speakerPortfolio.articles).toEqual([]);
  expect(JSON.stringify(speakerPortfolio)).not.toMatch(/did:|creditText/i);

  const soloArt = speakerPortfolio.events.find((e) => e.title === "Solo Talk")?.articles[0];
  expect(soloArt).toMatchObject({ title: "公开分享整理稿", editorial: true });
  const soloRead = await speakerAccess.read(soloArt?.id ?? "");
  expect(soloRead).toMatchObject({
    kind: "article",
    attribution: {
      editorial: true,
      credits: [{ name: "Author", role: "speaker", owner: true }],
      note: "整理自现场公开分享",
    },
  });
  expect(JSON.stringify(soloRead)).not.toContain("did:");

  const panelAliceArt = speakerPortfolio.events.find((e) => e.title === "Multi Speaker Forum")?.articles[0];
  expect(panelAliceArt).toMatchObject({ title: "Alice 论坛发言整理稿", editorial: true });
  const panelAliceRead = await speakerAccess.read(panelAliceArt?.id ?? "");
  expect(panelAliceRead).toMatchObject({
    kind: "article",
    attribution: {
      editorial: true,
      credits: [{ name: "Alice", role: "speaker", owner: true }],
    },
  });

  await vi.waitFor(() => expect(compilerFeed.mock.lastCall?.[0].articles).toHaveLength(1));
  const compilerPortfolio = compilerFeed.mock.lastCall?.[0];
  const compilerAccess = compilerFeed.mock.lastCall?.[1];
  if (!compilerPortfolio || !compilerAccess) throw new Error("Missing compiler portfolio");
  expect(compilerPortfolio.events).toEqual([]);
  expect(compilerPortfolio.articles.map((a) => a.title)).toEqual(["Bob Original Essay"]);
  expect(compilerPortfolio.articles[0]).not.toHaveProperty("editorial");
  expect(await compilerAccess.read(compilerPortfolio.articles[0]?.id ?? "")).toMatchObject({
    kind: "article",
    attribution: {
      editorial: false,
      credits: [{ name: "Bob", role: "author", owner: true }],
    },
  });

  await vi.waitFor(() => expect(guestFeed.mock.lastCall?.[0].events[0]?.articles).toHaveLength(1));
  const guestPortfolio = guestFeed.mock.lastCall?.[0];
  expect(guestPortfolio?.articles).toEqual([]);
  expect(guestPortfolio?.events[0]?.articles.map((a) => a.title)).toEqual(["Carol Own Article"]);
  expect(guestPortfolio?.events[0]?.articles[0]).toMatchObject({ editorial: true });

  stopSpeaker();
  stopCompiler();
  stopGuest();
  device.dispose();
});

test.each([false, true])("assigns a slide-less Recap only to credited speakers and respects withdrawals (panel %s)", async (panel) => {
  const guest = "did:web:guest.example";
  const device = start(garden, { me: desk, city, residents: [desk, speaker, guest], now: at, offline: true, hangHost: true });
  const model = device.model<GardenModel>("garden");
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      lang: "en",
      title: "Observations",
      sections: [{ title: "Discussion", slide: 0, t: 0, paragraphs: [{ t: 0, text: "A field note." }] }],
    }),
  );
  const stored = await device.ctx.files.put(bytes, "application/json");
  const file = device.files.get(stored.cid);
  if (file) file.state = "sent";
  const agenda = [{ at, title: "Fieldwork", by: speaker, who: "Alice" }];
  if (panel) agenda.push({ at: at + 1000, title: "Results", by: guest, who: "Bob" });
  device.seed(desk, { type: "ev/event", key: "talk", to: city, body: { ...event("Session"), agenda } });
  device.seed(desk, {
    type: "arc/article",
    key: "talk:en",
    to: city,
    body: { kind: "recap", work: "talk", title: "Observations", event: desk + "~talk", lang: "en", file: stored.cid, size: stored.size },
  });
  const snapshot = async (who: string) => {
    const receive = vi.fn<(data: Portfolio) => void>();
    const stop = model.watchPortfolio(who, receive);
    await vi.waitFor(() => expect(receive).toHaveBeenCalled());
    stop();
    return receive.mock.lastCall?.[0].events[0]?.articles.length;
  };
  expect(await snapshot(speaker)).toBe(panel ? 0 : 1);
  if (panel) expect(await snapshot(guest)).toBe(0);
  const correction = { type: "arc/sharer", key: archiveCreatorKey(desk + "~talk:en", true), to: city };
  device.seed(desk, { ...correction, at: at + 1000, body: { credits: { creator: [{ name: "Alice", roleName: "Speaker" }] } } });
  expect(await snapshot(speaker)).toBe(0);
  device.seed(desk, {
    ...correction,
    at: at + 2000,
    body: { credits: { creator: [{ did: speaker, name: "Alice", roleName: "Speaker" }] } },
  });
  expect(await snapshot(speaker)).toBe(1);
  if (panel) expect(await snapshot(guest)).toBe(0);
  device.seed(desk, { ...correction, at: at + 3000, body: { credits: {} } });
  expect(await snapshot(speaker)).toBe(0);
  if (panel) expect(await snapshot(guest)).toBe(0);
  device.dispose();
});

test("slide-less Recaps resolve room photos without deck or dummy captions while authored Articles stay in portfolio.articles", async () => {
  const editor = "did:web:editor.example";
  const device = start(garden, {
    me: desk,
    city,
    residents: [desk, speaker, editor],
    now: at,
    offline: true,
    hangHost: true,
  });
  const model = device.model<GardenModel>("garden");

  const evRef = `${desk}~roundtable`;
  device.seed(desk, {
    type: "ev/event",
    key: "roundtable",
    to: city,
    body: {
      title: "Sleep Roundtable",
      start: at,
      end: at + 3_600_000,
      place: "Garden",
      about: "Audio roundtable without slides",
      agenda: [{ at, title: "Thermal Sleep", by: speaker, who: "Alice" }],
    },
  });

  const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const storedPhoto = await device.ctx.files.put(photoBytes, "image/jpeg");
  const photoEntry = device.files.get(storedPhoto.cid);
  if (photoEntry) photoEntry.state = "sent";

  const photoRef = `${desk}~stage-photo`;
  const photoBlockId = recapBlockId(photoRef);
  device.seed(desk, {
    type: "arc/file",
    key: "stage-photo",
    to: city,
    body: {
      kind: "image",
      title: "IMG_8842",
      event: evRef,
      file: { cid: storedPhoto.cid, type: "image/jpeg", size: storedPhoto.size },
      w: 1600,
      h: 1066,
    },
  });

  const recapBytes = new TextEncoder().encode(
    JSON.stringify({
      lang: "en",
      title: "Why Cool Rooms Deepen Slow-Wave Sleep",
      subtitle: "Two measurements",
      lead: "Core heat loss mechanisms from the evening roundtable.",
      sections: [
        {
          t: 0,
          slide: 0,
          title: "Distal Vasodilation",
          paragraphs: [
            { t: 5, text: "Hands and feet release core heat before sleep onset." },
            { t: 12, kind: "figure", photo: photoBlockId, text: "" },
          ],
        },
      ],
    }),
  );
  const storedRecap = await device.ctx.files.put(recapBytes, "application/json");
  const recapEntry = device.files.get(storedRecap.cid);
  if (recapEntry) recapEntry.state = "sent";

  device.seed(editor, {
    type: "arc/article",
    key: "sleep-recap:en",
    to: city,
    body: {
      kind: "recap",
      work: "sleep-recap",
      title: "Why Cool Rooms Deepen Slow-Wave Sleep",
      event: evRef,
      from: [photoRef],
      lang: "en",
      file: storedRecap.cid,
      size: storedRecap.size,
      creator: [{ did: editor, name: "Bob", roleName: "Compiler" }],
    },
  });

  const essayBytes = new TextEncoder().encode(
    JSON.stringify({
      lang: "en",
      title: "Independent Circadian Essay",
      sections: [{ t: 0, slide: 0, title: "Field Observations", paragraphs: [{ t: 1, text: "Original authored prose." }] }],
    }),
  );
  const storedEssay = await device.ctx.files.put(essayBytes, "application/json");
  const essayEntry = device.files.get(storedEssay.cid);
  if (essayEntry) essayEntry.state = "sent";

  device.seed(speaker, {
    type: "arc/article",
    key: "circadian-essay:en",
    to: city,
    body: {
      kind: "article",
      title: "Independent Circadian Essay",
      event: evRef,
      lang: "en",
      file: storedEssay.cid,
      size: storedEssay.size,
      creator: [{ did: speaker, name: "Alice", roleName: "Author" }],
    },
  });

  const feed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const stop = model.watchPortfolio(speaker, feed);

  await vi.waitFor(() => {
    const p = feed.mock.lastCall?.[0];
    expect(p?.articles.map((a) => a.title)).toEqual(["Independent Circadian Essay"]);
    expect(p?.events[0]?.articles.map((a) => a.title)).toEqual(["Why Cool Rooms Deepen Slow-Wave Sleep"]);
  });

  const portfolio = feed.mock.lastCall?.[0];
  const access = feed.mock.lastCall?.[1];
  if (!portfolio || !access) throw new Error("Missing portfolio");

  expect(portfolio.articles[0]).not.toHaveProperty("editorial");
  const recapSummary = portfolio.events[0]?.articles[0];
  expect(recapSummary).toMatchObject({
    subtitle: "Two measurements",
    lead: "Core heat loss mechanisms from the evening roundtable.",
    title: "Why Cool Rooms Deepen Slow-Wave Sleep",
    editorial: true,
  });

  const recapContent = await access.read(recapSummary?.id ?? "");
  expect(recapContent).toMatchObject({
    kind: "article",
    article: {
      title: "Why Cool Rooms Deepen Slow-Wave Sleep",
      sections: [
        {
          title: "Distal Vasodilation",
          paragraphs: [{ text: "Hands and feet release core heat before sleep onset." }, { kind: "figure", photo: photoBlockId, text: "" }],
        },
      ],
    },
    attribution: {
      editorial: true,
      credits: [{ name: "Alice", role: "speaker", owner: true }],
    },
  });

  const imageContent = await access.read(recapSummary?.id ?? "", undefined, photoBlockId);
  expect(imageContent).toEqual({
    kind: "image",
    mime: "image/jpeg",
    bytes: photoBytes,
  });
  expect(await access.read(recapSummary?.id ?? "", undefined, "0".repeat(64))).toBeUndefined();

  const editorCredits = await unwrapOutcome(model.commands.credits.run({ target: editor }));
  expect(editorCredits.items).toMatchObject([
    {
      kind: "article",
      workKind: "recap",
      creator: [
        { did: speaker, name: "Alice", roleName: "Speaker" },
        { did: editor, name: "Bob", roleName: "Editor" },
      ],
    },
  ]);

  stop();
  device.dispose();
});

test("propagates hero cover and lead/about summary into portfolio items and classifies post/note social receipts under related", async () => {
  const editor = "did:web:editor.example";
  const device = start(garden, {
    me: desk,
    city,
    residents: [desk, speaker, editor],
    now: at,
    offline: true,
    hangHost: true,
  });
  const model = device.model<GardenModel>("garden");

  const evRef = `${desk}~keynote`;
  device.seed(desk, {
    type: "ev/event",
    key: "keynote",
    to: city,
    body: {
      title: "Morning Keynote",
      start: at,
      end: at + 3_600_000,
      place: "Auditorium",
      about: "Opening session",
      agenda: [{ at, title: "Keynote", by: speaker, who: "Tom Sanderson" }],
    },
  });

  const coverBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const storedCover = await device.ctx.files.put(coverBytes, "image/png");
  const coverFile = device.files.get(storedCover.cid);
  if (coverFile) coverFile.state = "sent";

  const recapBytes = new TextEncoder().encode(
    JSON.stringify({
      lang: "en",
      title: "How Local-First Archives Preserve Talks",
      lead: "Signed editions keep talks readable across decades.",
      sections: [{ t: 0, slide: 0, title: "Architecture", paragraphs: [{ t: 1, text: "Content-addressed blobs." }] }],
    }),
  );
  const storedRecap = await device.ctx.files.put(recapBytes, "application/json");
  const recapFile = device.files.get(storedRecap.cid);
  if (recapFile) recapFile.state = "sent";

  device.seed(editor, {
    type: "arc/article",
    key: "keynote-recap:en",
    to: city,
    body: {
      kind: "recap",
      work: "keynote-recap",
      title: "How Local-First Archives Preserve Talks",
      about: "Fallback about summary",
      event: evRef,
      lang: "en",
      file: storedRecap.cid,
      size: storedRecap.size,
      cover: { cid: storedCover.cid, type: "image/png", size: storedCover.size, w: 1400, h: 788 },
      creator: [
        { did: speaker, name: "Tom Sanderson", roleName: "Speaker" },
        { did: editor, name: "Desk", roleName: "Editor" },
      ],
    },
  });

  const essayBytes = new TextEncoder().encode(
    JSON.stringify({
      lang: "en",
      title: "Notes on Durable Publishing",
      sections: [{ t: 0, slide: 0, title: "Part I", paragraphs: [{ t: 1, text: "Plain durable formats." }] }],
    }),
  );
  const storedEssay = await device.ctx.files.put(essayBytes, "application/json");
  const essayFile = device.files.get(storedEssay.cid);
  if (essayFile) essayFile.state = "sent";

  device.seed(speaker, {
    type: "arc/article",
    key: "durable-notes:en",
    to: city,
    body: {
      kind: "article",
      title: "Notes on Durable Publishing",
      about: "About-derived summary when manuscript lead is omitted.",
      lang: "en",
      file: storedEssay.cid,
      size: storedEssay.size,
      cover: { cid: storedCover.cid, type: "image/png", size: storedCover.size, w: 1200, h: 630 },
      creator: [{ did: speaker, name: "Tom Sanderson", roleName: "Author" }],
    },
  });

  device.seed(editor, {
    type: "post/note",
    key: "social-share",
    to: city,
    body: {
      event: evRef,
      segments: ["Shared thread"],
      text: "Shared thread",
      creator: [{ did: speaker, name: "Tom Sanderson", roleName: "Speaker" }],
      receipts: [{ platform: "x", id: "101", url: "https://x.com/example/status/101" }],
    },
  });

  const feed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const stop = model.watchPortfolio(speaker, feed);

  await vi.waitFor(() => {
    const p = feed.mock.lastCall?.[0];
    expect(p?.events[0]?.articles).toHaveLength(1);
    expect(p?.articles).toHaveLength(1);
  });

  const portfolio = feed.mock.lastCall?.[0];
  const access = feed.mock.lastCall?.[1];
  if (!portfolio || !access) throw new Error("Missing portfolio");

  const recapItem = portfolio.events[0]?.articles[0];
  expect(recapItem).toMatchObject({
    title: "How Local-First Archives Preserve Talks",
    editorial: true,
    lead: "Signed editions keep talks readable across decades.",
    summary: "Signed editions keep talks readable across decades.",
    coverCid: storedCover.cid,
    cover: { cid: storedCover.cid, mime: "image/png", size: storedCover.size, w: 1400, h: 788 },
  });

  const articleItem = portfolio.articles[0];
  expect(articleItem).toMatchObject({
    title: "Notes on Durable Publishing",
    lead: "About-derived summary when manuscript lead is omitted.",
    summary: "About-derived summary when manuscript lead is omitted.",
    coverCid: storedCover.cid,
    cover: { cid: storedCover.cid, mime: "image/png", size: storedCover.size, w: 1200, h: 630 },
  });

  expect(await access.read(recapItem?.id ?? "", undefined, "cover")).toEqual({
    kind: "image",
    mime: "image/png",
    bytes: coverBytes,
  });

  const speakerCredits = await unwrapOutcome(model.commands.credits.run({ target: speaker }));
  const socialCredit = speakerCredits.items.find((item) => item.kind === "post");
  expect(socialCredit).toMatchObject({
    kind: "post",
    role: "related",
    url: "https://x.com/example/status/101",
  });
  expect(speakerCredits.items.filter((item) => item.kind === "post" && item.role === "creator")).toEqual([]);

  stop();
  device.dispose();
});

test("resolves primary URLs, co-authorship, site conflicts, handle reassignment, and untitled slide-0 companion inline photos", async () => {
  const lin = "did:web:lin.example";
  const mei = "did:web:mei.example";
  const bob = "did:web:bob.example";
  const editor = "did:web:editor.example";
  const device = start(garden, {
    me: desk,
    city,
    residents: [desk, lin, mei, bob, editor],
    now: at,
    offline: true,
    hangHost: true,
  });
  const model = device.model<GardenModel>("garden");

  device.seed(lin, { type: "garden/name", key: "lin", to: city, at: at - 50_000, body: {} });
  device.seed(lin, { type: "site/card", key: "card", to: city, at: at - 50_000, body: { name: "Lin", bio: "Writer", links: [] } });
  device.seed(lin, {
    type: "site/index",
    key: "site",
    to: city,
    at: at - 50_000,
    body: { kind: "static", files: { "/index.html": { hash: "bafy-home", mime: "text/html", size: 64 } } },
  });

  device.seed(mei, { type: "garden/name", key: "mei", to: city, at: at - 50_000, body: {} });
  device.seed(mei, {
    type: "site/index",
    key: "site",
    to: city,
    at: at - 50_000,
    body: { kind: "garden", root: "home", pages: ["home"] },
  });

  const inlinePhotoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6]);
  const storedInlinePhoto = await device.ctx.files.put(inlinePhotoBytes, "image/png");
  const inlineEntry = device.files.get(storedInlinePhoto.cid);
  if (inlineEntry) inlineEntry.state = "sent";

  const companionPhotoRef = `${lin}~mountain-img-0`;
  const companionPhotoId = recapBlockId(companionPhotoRef);
  device.seed(lin, {
    type: "arc/file",
    key: "mountain-img-0",
    to: city,
    at: at - 40_000,
    body: {
      kind: "image",
      title: "Ridge Mist",
      file: { cid: storedInlinePhoto.cid, type: "image/png", size: storedInlinePhoto.size },
      w: 1200,
      h: 800,
    },
  });

  const putBody = async (lang: string, title: string) => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        lang,
        title,
        lead: `Lead for ${title}`,
        sections: [
          {
            t: 0,
            slide: 0,
            paragraphs: [
              { t: 0, text: "Untitled slide-zero prose." },
              { t: 1, kind: "figure", photo: companionPhotoId, text: "Ridge Mist" },
            ],
          },
        ],
      }),
    );
    const stored = await device.ctx.files.put(bytes, "application/json");
    const entry = device.files.get(stored.cid);
    if (entry) entry.state = "sent";
    return stored;
  };

  const enBody = await putBody("en", "Walking Home");
  const zhBody = await putBody("zh-Hans", "山中归途");
  device.seed(lin, {
    type: "arc/article",
    key: "walking-home:en",
    to: city,
    at: at - 30_000,
    body: {
      kind: "article",
      work: "walking-home",
      title: "Walking Home",
      about: "English summary.",
      from: [companionPhotoRef],
      lang: "en",
      file: enBody.cid,
      size: enBody.size,
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });
  device.seed(lin, {
    type: "arc/article",
    key: "walking-home:zh-Hans",
    to: city,
    at: at - 29_000,
    body: {
      kind: "article",
      work: "walking-home",
      title: "山中归途",
      about: "中文摘要。",
      from: [companionPhotoRef],
      lang: "zh-Hans",
      file: zhBody.cid,
      size: zhBody.size,
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });

  const coBody = await putBody("en", "Shared Horizon");
  device.seed(lin, {
    type: "arc/article",
    key: "shared-horizon:en",
    to: city,
    at: at - 25_000,
    body: {
      kind: "article",
      work: "shared-horizon",
      title: "Shared Horizon",
      about: "Co-authored summary.",
      lang: "en",
      file: coBody.cid,
      size: coBody.size,
      creator: [
        { did: lin, name: "Lin", roleName: "Author" },
        { did: mei, name: "Mei", roleName: "Author" },
      ],
    },
  });

  const edBody = await putBody("en", "Editor Only Piece");
  device.seed(desk, {
    type: "arc/article",
    key: "editor-only:en",
    to: city,
    at: at - 20_000,
    body: {
      kind: "article",
      work: "editor-only",
      title: "Editor Only Piece",
      about: "Not authored by editor.",
      lang: "en",
      file: edBody.cid,
      size: edBody.size,
      creator: [{ did: editor, name: "Ed", roleName: "Editor" }],
    },
  });

  const linFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const meiFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const editorFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const stopLin = model.watchPortfolio(lin, linFeed);
  const stopMei = model.watchPortfolio(mei, meiFeed);
  const stopEditor = model.watchPortfolio(editor, editorFeed);

  await vi.waitFor(() => {
    expect(linFeed.mock.lastCall?.[0].articles).toHaveLength(3);
    expect(meiFeed.mock.lastCall?.[0].articles).toHaveLength(1);
    expect(editorFeed).toHaveBeenCalled();
  });

  expect(editorFeed.mock.lastCall?.[0].articles).toEqual([]);

  const linArticles = linFeed.mock.lastCall?.[0].articles ?? [];
  const walkEn = linArticles.find((a) => a.title === "Walking Home") as Record<string, unknown> | undefined;
  const walkZh = linArticles.find((a) => a.title === "山中归途") as Record<string, unknown> | undefined;
  const sharedLin = linArticles.find((a) => a.title === "Shared Horizon") as Record<string, unknown> | undefined;

  expect(walkEn).toMatchObject({
    primaryHandle: "lin",
    primaryPath: expect.stringMatching(/^\/@lin\/articles\/walking-home-[0-9a-f]{10,}$/),
    archivePath: expect.stringMatching(/^\/archive\/b\/walking-home-[0-9a-f]{10,}$/),
  });
  expect(walkZh).toMatchObject({
    primaryHandle: "lin",
    primaryPath: `${String(walkEn?.primaryPath)}?article=zh-Hans`,
    archivePath: `${String(walkEn?.archivePath)}?article=zh-Hans`,
  });
  expect(sharedLin?.primaryHandle).toBeUndefined();
  expect(sharedLin?.primaryPath).toMatch(/^\/archive\/b\/shared-horizon-[0-9a-f]{10,}$/);

  const linAccess = linFeed.mock.lastCall?.[1];
  if (!linAccess) throw new Error("Missing lin access");
  const openedWalk = await linAccess.read(String(walkEn?.id));
  expect(openedWalk).toMatchObject({
    kind: "article",
    article: { title: "Walking Home" },
    attribution: { editorial: false, credits: [{ name: "Lin", role: "author", owner: true }] },
  });
  const loadedPhoto = await linAccess.read(String(walkEn?.id), undefined, companionPhotoId);
  expect(loadedPhoto).toEqual({ kind: "image", mime: "image/png", bytes: inlinePhotoBytes });

  const openedSharedMei = await meiFeed.mock.lastCall?.[1]?.read(String(meiFeed.mock.lastCall?.[0].articles[0]?.id));
  expect(openedSharedMei).toMatchObject({
    kind: "article",
    attribution: {
      editorial: false,
      credits: [
        { name: "Lin", role: "author" },
        { name: "Mei", role: "author", owner: true },
      ],
    },
  });

  device.seed(lin, {
    type: "site/index",
    key: "site",
    to: city,
    at: at - 10_000,
    body: {
      kind: "static",
      files: {
        "/index.html": { hash: "bafy-home", mime: "text/html", size: 64 },
        "/articles.html": { hash: "bafy-custom-articles", mime: "text/html", size: 64 },
      },
    },
  });
  await vi.waitFor(() => {
    const updated = linFeed.mock.lastCall?.[0].articles.find((a) => a.title === "Walking Home") as Record<string, unknown> | undefined;
    expect(updated?.primaryHandle).toBeUndefined();
    expect(updated?.primaryPath).toBe(walkEn?.archivePath);
  });

  device.seed(lin, {
    type: "site/index",
    key: "site",
    to: city,
    at: at - 9_000,
    body: { kind: "static", files: { "/index.html": { hash: "bafy-home", mime: "text/html", size: 64 } } },
  });
  device.seed(lin, { type: "garden/name", key: "lin-chen", to: city, at: at - 8_800, body: {} });
  await vi.waitFor(() => {
    const updated = linFeed.mock.lastCall?.[0].articles.find((a) => a.title === "Walking Home") as Record<string, unknown> | undefined;
    expect(updated?.primaryHandle).toBe("lin-chen");
    expect(String(updated?.primaryPath)).toMatch(/^\/@lin-chen\/articles\/walking-home-/);
  });

  device.seed(bob, { type: "garden/name", key: "lin", to: city, at: at - 8_500, body: {} });
  device.seed(bob, {
    type: "site/index",
    key: "site",
    to: city,
    at: at - 8_400,
    body: { kind: "garden", root: "home", pages: ["home"] },
  });
  const bobFeed = vi.fn<(data: Portfolio) => void>();
  const stopBob = model.watchPortfolio(bob, bobFeed);
  await vi.waitFor(() => expect(bobFeed).toHaveBeenCalled());
  expect(bobFeed.mock.lastCall?.[0].articles).toEqual([]);

  device.seed(lin, { type: "arc/mark", key: "work:walking-home", to: city, at: at - 7_000, body: { to: "hide" } });
  await vi.waitFor(() => {
    expect(linFeed.mock.lastCall?.[0].articles.some((a) => a.title === "Walking Home")).toBe(false);
  });
  expect(await linAccess.read(String(walkEn?.id))).toBeUndefined();

  device.seed(lin, { type: "arc/mark", key: "work:walking-home", to: city, at: at - 6_000, body: { to: "open" } });
  await vi.waitFor(() => {
    expect(linFeed.mock.lastCall?.[0].articles.some((a) => a.title === "Walking Home")).toBe(true);
  });

  stopBob();
  stopLin();
  stopMei();
  stopEditor();
  device.dispose();
});

test("lists 100 standalone arc/article works with 0 manuscript blob reads on initial and repeat watchPortfolio and reads 1 blob lazily on open", async () => {
  const lin = "did:web:lin-100.example";
  const device = start(garden, {
    me: desk,
    city,
    residents: [desk, lin],
    now: at,
    offline: true,
    hangHost: true,
  });
  const model = device.model<GardenModel>("garden");

  for (let i = 1; i <= 100; i++) {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        lang: "en",
        title: `Standalone Essay ${i}`,
        lead: `Summary for standalone essay ${i}.`,
        sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: `Body text for essay ${i}.` }] }],
      }),
    );
    const stored = await device.ctx.files.put(bytes, "application/json");
    const entry = device.files.get(stored.cid);
    if (entry) entry.state = "sent";
    device.seed(lin, {
      type: "arc/article",
      key: `essay-${i}:en`,
      to: city,
      at: at - 200_000 + i * 100,
      body: {
        kind: "article",
        work: `essay-${i}`,
        title: `Standalone Essay ${i}`,
        about: `Summary for standalone essay ${i}.`,
        lang: "en",
        file: stored.cid,
        size: stored.size,
        creator: [{ did: lin, name: "Lin", roleName: "Author" }],
      },
    });
  }

  const readSpy = vi.spyOn(device.ctx.files, "read");

  const firstFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const stopFirst = model.watchPortfolio(lin, firstFeed);
  await vi.waitFor(() => expect(firstFeed.mock.lastCall?.[0].articles).toHaveLength(100));
  expect(readSpy).toHaveBeenCalledTimes(0);

  const secondFeed = vi.fn<(data: Portfolio, access: PortfolioAccess) => void>();
  const stopSecond = model.watchPortfolio(lin, secondFeed);
  await vi.waitFor(() => expect(secondFeed.mock.lastCall?.[0].articles).toHaveLength(100));
  expect(readSpy).toHaveBeenCalledTimes(0);

  const target = firstFeed.mock.lastCall?.[0].articles[0];
  const access = firstFeed.mock.lastCall?.[1];
  if (!target || !access) throw new Error("Missing first article");
  const content = await access.read(target.id);
  expect(content).toMatchObject({ kind: "article", article: { title: "Standalone Essay 100" } });
  expect(readSpy).toHaveBeenCalledTimes(1);

  stopSecond();
  stopFirst();
  device.dispose();
});

test("PLOT_SANDBOX stays unchanged and portfolio-frame v2 verifies article refs against PortfolioAccess, rejects arbitrary URLs or unowned refs, navigates top-level, and remembers return state", async () => {
  expect(PLOT_SANDBOX).toBe("allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads");

  const lin = "did:web:lin-nav.example";
  const coauthor = "did:web:coauthor-nav.example";
  const outsider = "did:web:outsider-nav.example";
  const device = start(garden, {
    me: desk,
    city,
    residents: [desk, lin, coauthor, outsider],
    now: at,
    offline: true,
    hangHost: true,
  });
  const model = device.model<GardenModel>("garden");

  device.seed(lin, { type: "garden/name", key: "lin", to: city, at: at - 50_000, body: {} });
  device.seed(lin, {
    type: "site/index",
    key: "site",
    to: city,
    at: at - 49_000,
    body: { kind: "static", files: { "/index.html": { hash: "h", mime: "text/html", size: 12 } } },
  });

  const putEssay = async (lang: string, title: string) => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({ lang, title, sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: `${title} body` }] }] }),
    );
    const stored = await device.ctx.files.put(bytes, "application/json");
    const entry = device.files.get(stored.cid);
    if (entry) entry.state = "sent";
    return stored;
  };

  const soloEn = await putEssay("en", "Solo Navigation Essay");
  const soloZh = await putEssay("zh-Hans", "独立导航随笔");
  device.seed(lin, {
    type: "arc/article",
    key: "solo-nav:en",
    to: city,
    at: at - 30_000,
    body: {
      kind: "article",
      work: "solo-nav",
      title: "Solo Navigation Essay",
      lang: "en",
      file: soloEn.cid,
      size: soloEn.size,
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });
  device.seed(lin, {
    type: "arc/article",
    key: "solo-nav:zh",
    to: city,
    at: at - 29_000,
    body: {
      kind: "article",
      work: "solo-nav",
      title: "独立导航随笔",
      lang: "zh-Hans",
      file: soloZh.cid,
      size: soloZh.size,
      creator: [{ did: lin, name: "Lin", roleName: "Author" }],
    },
  });

  const jointEn = await putEssay("en", "Joint Monograph");
  device.seed(lin, {
    type: "arc/article",
    key: "joint-nav:en",
    to: city,
    at: at - 28_000,
    body: {
      kind: "article",
      work: "joint-nav",
      title: "Joint Monograph",
      lang: "en",
      file: jointEn.cid,
      size: jointEn.size,
      creator: [
        { did: lin, name: "Lin", roleName: "Author" },
        { did: coauthor, name: "Mei", roleName: "Author" },
      ],
    },
  });

  const outsiderEn = await putEssay("en", "Outsider Piece");
  device.seed(outsider, {
    type: "arc/article",
    key: "outsider-nav:en",
    to: city,
    at: at - 27_000,
    body: {
      kind: "article",
      work: "outsider-nav",
      title: "Outsider Piece",
      lang: "en",
      file: outsiderEn.cid,
      size: outsiderEn.size,
      creator: [{ did: outsider, name: "Out", roleName: "Author" }],
    },
  });

  const evRef = `${desk}~nav-talk`;
  device.seed(desk, {
    type: "ev/event",
    key: "nav-talk",
    to: city,
    at: at - 40_000,
    body: {
      title: "Navigation Talk",
      start: at - 40_000,
      end: at - 36_400,
      place: "Hall",
      about: "",
      agenda: [{ at: at - 40_000, title: "Talk", by: lin, who: "Lin" }],
    },
  });
  const recapEn = await putEssay("en", "Navigation Talk Recap");
  device.seed(desk, {
    type: "arc/article",
    key: "nav-recap:en",
    to: city,
    at: at - 25_000,
    body: {
      kind: "recap",
      work: "nav-recap",
      event: evRef,
      title: "Navigation Talk Recap",
      lang: "en",
      file: recapEn.cid,
      size: recapEn.size,
      creator: [{ did: desk, name: "Desk", roleName: "Editor" }],
    },
  });

  await device.settle();

  const go = vi.fn<(path: string) => void>();
  const connectFrame = async () => {
    let port: MessagePort | undefined;
    const fakeFrame = {
      focus: vi.fn(),
      contentWindow: {
        postMessage(_msg: unknown, _origin: string, transfer: MessagePort[]) {
          port = transfer[0];
        },
      },
    } as unknown as HTMLIFrameElement;
    const messages: unknown[] = [];
    const cleanup = offerPortfolio(fakeFrame, lin, model.watchPortfolio, {
      here: "/@lin",
      navigation: {
        here: "/@lin",
        handle: "lin",
        articlesPath: "/@lin/articles",
        feedPath: "/@lin/feed.xml",
        go,
      },
    });
    if (!port) throw new Error("Missing transferred port");
    port.onmessage = (ev) => {
      messages.push(ev.data);
    };
    port.postMessage("subscribe");
    await vi.waitFor(() => expect(messages.length).toBeGreaterThanOrEqual(2));
    return { port, messages, cleanup, fakeFrame };
  };

  const first = await connectFrame();
  expect(first.messages[0]).toMatchObject({
    type: "host",
    version: 2,
    handle: "lin",
    articlesPath: "/@lin/articles",
    feedPath: "/@lin/feed.xml",
  });
  const page = first.messages.find((m): m is Portfolio => Boolean(m && typeof m === "object" && "articles" in m));
  if (!page) throw new Error("Missing portfolio payload");
  expect(page.events[0]?.articles[0]?.archivePath).toMatch(/^\/archive\/b\/navigation-talk-recap-/);

  const soloItem = page.articles.find((a) => a.title === "Solo Navigation Essay");
  const jointItem = page.articles.find((a) => a.title === "Joint Monograph");
  const recapRef = page.events[0]?.articles[0]?.id ?? "";
  if (!soloItem || !jointItem) throw new Error("Missing expected articles");

  first.port.postMessage({ type: "open-article", url: "https://evil.example/phish" });
  first.port.postMessage({ type: "open-article", ref: "article/forged?article=en" });
  first.port.postMessage({ type: "open-article", ref: recapRef });
  await new Promise((r) => setTimeout(r, 20));
  expect(go).not.toHaveBeenCalled();

  first.port.postMessage({
    type: "open-article",
    ref: soloItem.id,
    lang: "zh-Hans",
    scrollTop: 420,
    focusKey: soloItem.id,
  });
  await vi.waitFor(() => expect(go).toHaveBeenCalledWith(`${soloItem.primaryPath}?article=zh-Hans`));

  first.port.postMessage({
    type: "open-article",
    ref: jointItem.id,
    scrollTop: 180,
    focusKey: jointItem.id,
  });
  await vi.waitFor(() => expect(go).toHaveBeenCalledWith(jointItem.archivePath));

  first.port.postMessage({ type: "open-articles", scrollTop: 515, focusKey: "all-articles" });
  await vi.waitFor(() => expect(go).toHaveBeenCalledWith("/@lin/articles"));
  first.cleanup();
  first.port.close();

  const returned = await connectFrame();
  expect(returned.messages[0]).toMatchObject({
    type: "host",
    version: 2,
    restore: { scrollTop: 515, focusKey: "all-articles" },
  });
  expect(returned.fakeFrame.focus).toHaveBeenCalled();
  returned.cleanup();
  returned.port.close();
  device.dispose();
});
