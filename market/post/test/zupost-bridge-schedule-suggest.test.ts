// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import {
  attachZuPostBridge,
  buildZuPostCityPayload,
  type ZuPostEditorialSuggestion,
  type ZuPostSchedulableAccount,
  type ZuPostScheduleResult,
} from "../src/client/zupost-bridge.ts";
import * as postApp from "../src/index.ts";
import type { PostModel, PostSnapshot, SocialAccount } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const BRIDGE_CHANNEL = "zupost-city-bridge";

let activeRoot: Context | undefined;
afterEach(async () => {
  if (activeRoot) {
    await activeRoot.fiber.dispose();
    activeRoot = undefined;
  }
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function baseSnapshot(now: number): PostSnapshot {
  return {
    now,
    zoneMinutes: 0,
    cityDid: "did:zu:city",
    me: "did:zu:ada",
    aiAvailable: true,
    platforms: [],
    slotTimes: ["12:00", "17:00"],
    drafts: [],
    posted: [],
    replies: [],
    loadingReplies: false,
  };
}

test("buildZuPostCityPayload maps session.aiAvailable and schedulableAccounts across me, entity:*, city:main, and delegated without leaking secrets", () => {
  const now = Date.now();
  const meAccountWithExtraRuntimeSecret = Object.assign(
    {
      platform: "bsky" as const,
      id: "did:plc:ada",
      handle: "ada.bsky.social",
      name: "Ada Personal",
      owner: "me" as const,
      broken: false,
    },
    {
      secret: "bsky-app-password-secret",
      accessToken: "oauth-token-leak",
    },
  ) as SocialAccount;

  const entitySnap: PostSnapshot = {
    ...baseSnapshot(now),
    aiAvailable: true,
    entities: [
      {
        key: "longevity",
        name: "Longevity Track",
        accounts: [{ platform: "x", account: "acc-x-track" }],
        since: 0,
        by: "did:zu:ada",
        at: now,
        pending: false,
      },
    ],
    platforms: [
      {
        platform: "bsky",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "password",
        queued: 0,
        accounts: [
          meAccountWithExtraRuntimeSecret,
          {
            platform: "bsky",
            id: "did:plc:broken",
            handle: "broken.bsky.social",
            name: "Broken Account",
            owner: "me",
            broken: true,
          },
        ],
      },
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [
          {
            platform: "x",
            id: "acc-x-track",
            handle: "zu_longevity",
            name: "Zu Longevity",
            owner: "city",
            broken: false,
          },
        ],
      },
      {
        platform: "farcaster",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "signer",
        queued: 0,
        accounts: [
          {
            platform: "farcaster",
            id: "fid-900",
            handle: "curator.eth",
            name: "Curator",
            owner: "delegated",
            holder: "did:zu:curator",
            broken: false,
          },
        ],
      },
    ],
  };

  const payload = buildZuPostCityPayload(entitySnap, undefined, "Ada");
  const session = payload.session as Readonly<Record<string, unknown>>;
  expect(session.aiAvailable).toBe(true);

  const schedulable = payload.schedulableAccounts as readonly ZuPostSchedulableAccount[];
  expect(schedulable).toHaveLength(3);
  expect(schedulable).toEqual([
    {
      platform: "bsky",
      id: "did:plc:ada",
      owner: "me",
      handle: "ada.bsky.social",
      name: "Ada Personal",
      entityIds: ["me:did:zu:ada"],
    },
    {
      platform: "x",
      id: "acc-x-track",
      owner: "city",
      handle: "zu_longevity",
      name: "Zu Longevity",
      entityIds: ["entity:longevity"],
    },
    {
      platform: "farcaster",
      id: "fid-900",
      owner: "delegated",
      holder: "did:zu:curator",
      handle: "curator.eth",
      name: "Curator",
      entityIds: ["delegated:did:zu:curator"],
    },
  ]);

  const delegatedBundle = buildZuPostCityPayload({
    ...entitySnap,
    platforms: entitySnap.platforms.map((p) =>
      p.platform !== "farcaster"
        ? p
        : {
            ...p,
            accounts: [
              ...p.accounts,
              {
                platform: "farcaster",
                id: "fid-901",
                handle: "other.eth",
                name: "Another editor",
                owner: "delegated",
                holder: "did:zu:other",
                broken: false,
              },
            ],
          },
    ),
  });
  expect(delegatedBundle.entities).toContainEqual(
    expect.objectContaining({
      id: "delegated:did:zu:other",
      expectedHandles: { farcaster: "other.eth" },
    }),
  );
  expect(delegatedBundle.entities).toContainEqual(
    expect.objectContaining({
      id: "delegated:did:zu:curator",
      expectedHandles: { farcaster: "curator.eth" },
    }),
  );
  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain("bsky-app-password-secret");
  expect(serialized).not.toContain("oauth-token-leak");
  expect(schedulable[0]).not.toHaveProperty("secret");
  expect(schedulable[0]).not.toHaveProperty("accessToken");

  const fallbackCitySnap: PostSnapshot = {
    ...entitySnap,
    aiAvailable: false,
    entities: [],
  };
  const fallbackPayload = buildZuPostCityPayload(fallbackCitySnap, undefined, "Ada");
  expect((fallbackPayload.session as Readonly<Record<string, unknown>>).aiAvailable).toBe(false);
  const fallbackAccounts = fallbackPayload.schedulableAccounts as readonly ZuPostSchedulableAccount[];
  expect(fallbackAccounts.find((a) => a.id === "acc-x-track")?.entityIds).toEqual(["city:main"]);
  expect(fallbackAccounts.find((a) => a.id === "fid-900")?.entityIds).toEqual(["delegated:did:zu:curator", "city:main"]);
});

test("ZUPOST_SCHEDULE_DRAFT reuses existing Archive CIDs, uploads base64 local media, schedules via post commands, and rejects cross-scope or past timestamps", async () => {
  await applyLanguages(["en"]);
  const now = Date.now();
  const futureRunAt = now + 3_600_000;
  const bskyUploads: { readonly mime: string; readonly size: number }[] = [];
  const bskyScheduled: { readonly id: string; readonly runAt: number; readonly account?: string }[] = [];

  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now,
    services: {
      bsky: async (call, input) => {
        if (call === "state") {
          return {
            on: true,
            broken: false,
            authKind: "password",
            queued: bskyScheduled.length,
            accounts: [{ id: "did:plc:ada", handle: "ada.bsky.social", name: "Ada", owner: "me", broken: false }],
          };
        }
        if (call === "queue") {
          return {
            jobs: bskyScheduled.map((j) => ({
              id: j.id,
              runAt: j.runAt,
              status: "queued",
              ...(j.account ? { account: j.account } : {}),
            })),
          };
        }
        if (call === "upload") {
          const rec = input as { readonly bytes: Uint8Array; readonly mime: string };
          bskyUploads.push({ mime: rec.mime, size: rec.bytes.byteLength });
          return { ok: true };
        }
        if (call === "schedule") {
          const rec = input as { readonly id: string; readonly runAt: number; readonly account?: string };
          bskyScheduled.push(rec);
          return { ok: true };
        }
        if (call === "unschedule") return { ok: true };
        return {};
      },
    },
  });

  try {
    const baseModel = dev.model<PostModel>("post");
    await baseModel.commands.refreshConnections.run({});

    const archiveSaved = await baseModel.commands.uploadMedia.run({
      bytes: new TextEncoder().encode("EXISTING_ARCHIVE_PHOTO_BYTES"),
      mime: "image/webp",
      alt: "Archive stage",
      origin: "archive",
      fromRef: "did:zu:ada~stage-photo",
    });
    expect(archiveSaved.ok).toBe(true);
    if (!archiveSaved.ok) throw new Error("archive seed failed");
    const archiveCid = archiveSaved.data.cid;

    const uploadMediaCalls: unknown[] = [];
    const model: PostModel = {
      ...baseModel,
      commands: {
        ...baseModel.commands,
        uploadMedia: {
          ...baseModel.commands.uploadMedia,
          run: async (args) => {
            uploadMediaCalls.push(args);
            return baseModel.commands.uploadMedia.run(args);
          },
        },
      },
    };

    activeRoot = new Context();
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.post", model) }, "post"));

    const rpcResults = new Map<string, { readonly ok: boolean; readonly data?: unknown; readonly error?: string }>();
    const onWindowMsg = (ev: MessageEvent): void => {
      const msg = ev.data;
      if (msg && typeof msg === "object" && msg.channel === BRIDGE_CHANNEL && msg.type === "ZUPOST_RPC_RESULT") {
        rpcResults.set(String(msg.reqId), {
          ok: Boolean(msg.ok),
          ...(msg.data !== undefined ? { data: msg.data } : {}),
          ...(typeof msg.error === "string" ? { error: msg.error } : {}),
        });
      }
    };
    window.addEventListener("message", onWindowMsg);

    const dispatchSchedule = (reqId: string, payload: unknown): void => {
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          source: window,
          data: {
            channel: BRIDGE_CHANNEL,
            direction: "from-extension",
            type: "ZUPOST_SCHEDULE_DRAFT",
            reqId,
            payload,
          },
        }),
      );
    };

    try {
      const validBase = {
        cityHost: window.location.host,
        cityDid: "did:zu:city",
        viewerDid: "did:zu:ada",
        runAt: futureRunAt,
        title: "Longevity Recap Thread",
        eventId: "did:zu:host~ev-longevity",
        fromRefs: ["did:zu:ada~stage-photo"],
        creator: [{ name: "Speaker" }],
        creditText: "With help from the event team.",
        channel: "zuzalu",
        targets: [{ platform: "bsky", account: "did:plc:ada", owner: "me" }],
        segments: [
          {
            text: "First thread entry from the Archive.",
            media: [
              {
                cid: archiveCid,
                mime: "image/webp",
                alt: "Archive stage",
                origin: "archive",
                fromRef: "did:zu:ada~stage-photo",
              },
            ],
          },
          {
            text: "Second thread entry with a local figure.",
            media: [
              {
                bytesBase64: btoa("LOCAL_UPLOADED_PNG_BYTES"),
                mime: "image/png",
                alt: "Glucose curve",
              },
            ],
          },
        ],
      };

      dispatchSchedule("rej-host", { ...validBase, cityHost: "evil.example.org" });
      dispatchSchedule("rej-city", { ...validBase, cityDid: "did:zu:other-city" });
      dispatchSchedule("rej-viewer", { ...validBase, viewerDid: "did:zu:intruder" });
      dispatchSchedule("rej-past", { ...validBase, runAt: now - 5_000 });
      dispatchSchedule("rej-target", {
        ...validBase,
        targets: [{ platform: "substack", account: "sub-1", owner: "me" }],
      });
      dispatchSchedule("rej-empty", {
        ...validBase,
        segments: [{ text: "   " }],
      });

      await vi.waitFor(() => {
        expect(rpcResults.get("rej-host")?.ok).toBe(false);
        expect(rpcResults.get("rej-city")?.ok).toBe(false);
        expect(rpcResults.get("rej-viewer")?.ok).toBe(false);
        expect(rpcResults.get("rej-past")?.ok).toBe(false);
        expect(rpcResults.get("rej-target")?.ok).toBe(false);
        expect(rpcResults.get("rej-empty")?.ok).toBe(false);
      });
      expect(bskyScheduled).toHaveLength(0);
      expect(uploadMediaCalls).toHaveLength(0);

      dispatchSchedule("ok-sched", validBase);
      await vi.waitFor(() => expect(rpcResults.has("ok-sched")).toBe(true));

      const okRes = rpcResults.get("ok-sched");
      expect(okRes?.ok).toBe(true);
      const schedData = okRes?.data as ZuPostScheduleResult;
      expect(schedData.runAt).toBe(Math.round(futureRunAt));
      expect(schedData.sentCount).toBe(1);
      expect(schedData.errors).toEqual([]);
      expect(schedData.draftId).toBeTruthy();

      expect(uploadMediaCalls).toHaveLength(1);
      expect(bskyScheduled).toHaveLength(1);
      expect(bskyUploads).toEqual([
        { mime: "image/webp", size: "EXISTING_ARCHIVE_PHOTO_BYTES".length },
        { mime: "image/png", size: "LOCAL_UPLOADED_PNG_BYTES".length },
      ]);

      const savedDraft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === schedData.draftId);
      expect(savedDraft).toBeDefined();
      expect(savedDraft?.scheduledAt).toBe(Math.round(futureRunAt));
      expect(savedDraft?.submitted).toBe(true);
      expect(savedDraft?.title).toBe("Longevity Recap Thread");
      expect(savedDraft?.event).toBe("did:zu:host~ev-longevity");
      expect(savedDraft?.from).toEqual(["did:zu:ada~stage-photo"]);
      expect(savedDraft).toMatchObject({ creator: validBase.creator, creditText: validBase.creditText });
      expect(savedDraft?.channel).toBe("zuzalu");
      expect(savedDraft?.segments).toHaveLength(2);
      expect(savedDraft?.segments[0]).toMatchObject({
        id: "seg-1",
        text: "First thread entry from the Archive.",
        media: [
          {
            cid: archiveCid,
            mime: "image/webp",
            origin: "archive",
            alt: "Archive stage",
            fromRef: "did:zu:ada~stage-photo",
          },
        ],
      });
      expect(savedDraft?.segments[1]?.id).toBe("seg-2");
      expect(savedDraft?.segments[1]?.media[0]).toMatchObject({
        mime: "image/png",
        origin: "local",
        alt: "Glucose curve",
      });
      expect(savedDraft?.segments[1]?.media[0]?.cid).not.toBe(archiveCid);
    } finally {
      window.removeEventListener("message", onWindowMsg);
    }
  } finally {
    dev.dispose();
  }
});

test("ZUPOST_SUGGEST_EDITS combines Archive insert-figure and AI replace-text suggestions and falls back gracefully offline", async () => {
  const now = Date.now();
  const postMessage = vi.fn();
  const fakeWindow = Object.assign(new EventTarget(), {
    location: { origin: "https://zuchiangmai.com", host: "zuchiangmai.com" },
    postMessage,
  });
  vi.stubGlobal("window", fakeWindow);

  const paraOne =
    "Um so in our ninety-day metabolic cohort across forty residents we noticed post-meal glucose recovery mattered more than fasting baselines.";
  const paraTwo = "Short transition.";
  const paraThree =
    "And basically when participants walked twenty minutes after dinner their continuous sensor curves stabilized within two weeks.";

  let currentSnap: PostSnapshot = {
    ...baseSnapshot(now),
    aiAvailable: true,
    archiveMaterials: [
      {
        id: "arc:img-used",
        ref: "did:zu:ada~img-used",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "Already placed cover",
        excerpt: "",
        cid: "cid-already-used",
        mime: "image/jpeg",
        eventRef: "ev-metabolic",
        tags: [],
        at: now,
      },
      {
        id: "arc:img-1",
        ref: "did:zu:ada~img-1",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "Cohort glucose chart",
        excerpt: "",
        cid: "cid-chart-1",
        mime: "image/png",
        eventRef: "ev-metabolic",
        tags: [],
        at: now,
      },
      {
        id: "arc:img-2",
        ref: "did:zu:ada~img-2",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "",
        excerpt: "",
        fileCid: "cid-hall-2",
        fileMime: "image/jpeg",
        eventRef: "ev-metabolic",
        tags: [],
        at: now,
      },
      {
        id: "arc:img-3",
        ref: "did:zu:ada~img-3",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "Third overflow photo",
        excerpt: "",
        cid: "cid-extra-3",
        mime: "image/jpeg",
        eventRef: "ev-metabolic",
        tags: [],
        at: now,
      },
      {
        id: "arc:img-other",
        ref: "did:zu:ada~img-other",
        source: "archive",
        kind: "image",
        workKind: "photo",
        title: "Different event photo",
        excerpt: "",
        cid: "cid-other-ev",
        mime: "image/jpeg",
        eventRef: "ev-unrelated",
        tags: [],
        at: now,
      },
    ],
  };

  let shouldFailAi = false;
  const polishText = vi.fn(async (text: string, mode: "polish" | "continue" | "article") => {
    expect(mode).toBe("article");
    if (shouldFailAi) throw new Error("Network offline");
    if (text.startsWith("Um so")) {
      return "Across forty residents in the ninety-day metabolic cohort, post-meal glucose recovery predicted outcomes better than fasting baselines.";
    }
    return "A twenty-minute walk after dinner stabilized continuous glucose curves within two weeks.";
  });

  const detach = attachZuPostBridge(
    () => currentSnap,
    () => () => {},
    {
      readFile: async () => undefined,
      upsertReceipt: async () => ({ noteKey: "n", receiptCount: 1 }),
      loadTapeQuotes: async () => [],
      polishText,
    },
  );

  const sendSuggest = (reqId: string, payload: unknown): void => {
    fakeWindow.dispatchEvent(
      Object.assign(new Event("message"), {
        origin: "https://zuchiangmai.com",
        source: fakeWindow,
        data: {
          channel: BRIDGE_CHANNEL,
          direction: "from-extension",
          type: "ZUPOST_SUGGEST_EDITS",
          reqId,
          payload,
        },
      }),
    );
  };

  const findRpc = (reqId: string): Readonly<Record<string, unknown>> | undefined =>
    postMessage.mock.calls.map((c) => c[0] as Readonly<Record<string, unknown>>).find((m) => m.reqId === reqId);
  const suggestionsOf = (msg: Readonly<Record<string, unknown>> | undefined): readonly ZuPostEditorialSuggestion[] =>
    ((msg?.data ?? {}) as { readonly suggestions?: readonly ZuPostEditorialSuggestion[] }).suggestions ?? [];

  try {
    sendSuggest("sug-bad-scope", {
      cityHost: "other.host",
      plainText: `${paraOne}\n\n${paraTwo}\n\n${paraThree}`,
    });
    expect(findRpc("sug-bad-scope")).toMatchObject({ ok: false });
    expect(polishText).not.toHaveBeenCalled();

    sendSuggest("sug-full", {
      cityHost: "zuchiangmai.com",
      cityDid: "did:zu:city",
      viewerDid: "did:zu:ada",
      title: "Metabolic Cohort Notes",
      plainText: `${paraOne}\n\n${paraTwo}\n\n${paraThree}`,
      eventId: "ev-metabolic",
      usedCids: ["cid-already-used"],
    });

    await vi.waitFor(() => expect(findRpc("sug-full")).toBeDefined());
    expect(polishText).toHaveBeenCalledTimes(2);

    const fullMsg = findRpc("sug-full");
    expect(fullMsg?.ok).toBe(true);
    const fullSuggestions = suggestionsOf(fullMsg);
    expect(fullSuggestions).toHaveLength(4);
    expect(fullSuggestions[0]).toMatchObject({
      authorLabel: "City Archive",
      kind: "insert-figure",
      summary: "Add Archive photo: Cohort glucose chart",
      targetText: paraOne,
      figureLabel: "Cohort glucose chart",
      figureCid: "cid-chart-1",
    });
    expect(fullSuggestions[1]).toMatchObject({
      authorLabel: "City Archive",
      kind: "insert-figure",
      summary: "Add Archive photo: Event photo",
      targetText: paraTwo,
      figureLabel: "Event photo",
      figureCid: "cid-hall-2",
    });
    expect(fullSuggestions[2]).toMatchObject({
      authorLabel: "City Editor",
      kind: "replace-text",
      summary: "Tighten paragraph for publication",
      targetText: paraOne,
      proposedText:
        "Across forty residents in the ninety-day metabolic cohort, post-meal glucose recovery predicted outcomes better than fasting baselines.",
    });
    expect(fullSuggestions[3]).toMatchObject({
      authorLabel: "City Editor",
      kind: "replace-text",
      summary: "Tighten paragraph for publication",
      targetText: paraThree,
      proposedText: "A twenty-minute walk after dinner stabilized continuous glucose curves within two weeks.",
    });

    polishText.mockClear();
    currentSnap = { ...currentSnap, aiAvailable: false };
    sendSuggest("sug-offline", {
      plainText: `${paraOne}\n\n${paraThree}`,
      eventId: "ev-metabolic",
      usedCids: ["cid-already-used"],
    });

    await vi.waitFor(() => expect(findRpc("sug-offline")).toBeDefined());
    expect(polishText).not.toHaveBeenCalled();
    const offlineSuggestions = suggestionsOf(findRpc("sug-offline"));
    expect(offlineSuggestions).toHaveLength(2);
    expect(offlineSuggestions.every((s) => s.kind === "insert-figure")).toBe(true);

    currentSnap = { ...currentSnap, aiAvailable: true };
    shouldFailAi = true;
    sendSuggest("sug-ai-err", {
      plainText: `${paraOne}\n\n${paraThree}`,
      eventId: "ev-metabolic",
      usedCids: ["cid-already-used", "cid-chart-1"],
    });

    await vi.waitFor(() => expect(findRpc("sug-ai-err")).toBeDefined());
    expect(findRpc("sug-ai-err")?.ok).toBe(true);
    const fallbackSuggestions = suggestionsOf(findRpc("sug-ai-err"));
    expect(fallbackSuggestions.map((s) => s.figureCid)).toEqual(["cid-hall-2", "cid-extra-3"]);
  } finally {
    detach();
  }
});

test("client wires polishText through post.polish to svc.ai for ZUPOST_SUGGEST_EDITS", async () => {
  await applyLanguages(["en"]);
  const now = Date.now();
  const aiCalls: unknown[] = [];

  const dev = start(postApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
    residents: ["did:zu:ada"],
    now,
    services: {
      ai: async (call, input) => {
        if (call === "chat") {
          aiCalls.push(input);
          return { text: "Polished editorial paragraph ready for publication." };
        }
        return {};
      },
    },
  });

  try {
    const model = dev.model<PostModel>("post");
    activeRoot = new Context();
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.post", model) }, "post"));

    const results = new Map<string, { readonly ok: boolean; readonly data?: unknown }>();
    const onMsg = (ev: MessageEvent): void => {
      const msg = ev.data;
      if (msg && typeof msg === "object" && msg.channel === BRIDGE_CHANNEL && msg.type === "ZUPOST_RPC_RESULT") {
        results.set(String(msg.reqId), { ok: Boolean(msg.ok), ...(msg.data !== undefined ? { data: msg.data } : {}) });
      }
    };
    window.addEventListener("message", onMsg);

    try {
      const rawParagraph =
        "So we recorded sixty minutes of open floor Q&A during the hardware symposium and distilled three practical lessons.";
      window.dispatchEvent(
        new MessageEvent("message", {
          origin: window.location.origin,
          source: window,
          data: {
            channel: BRIDGE_CHANNEL,
            direction: "from-extension",
            type: "ZUPOST_SUGGEST_EDITS",
            reqId: "e2e-suggest",
            payload: {
              cityHost: window.location.host,
              cityDid: "did:zu:city",
              viewerDid: "did:zu:ada",
              plainText: rawParagraph,
            },
          },
        }),
      );

      await vi.waitFor(() => expect(results.has("e2e-suggest")).toBe(true));
      expect(aiCalls).toHaveLength(1);
      const out = results.get("e2e-suggest");
      expect(out?.ok).toBe(true);
      const suggestions = ((out?.data ?? {}) as { readonly suggestions?: readonly ZuPostEditorialSuggestion[] }).suggestions ?? [];
      expect(suggestions).toEqual([
        expect.objectContaining({
          authorLabel: "City Editor",
          kind: "replace-text",
          summary: "Tighten paragraph for publication",
          targetText: rawParagraph,
          proposedText: "Polished editorial paragraph ready for publication.",
        }),
      ]);
    } finally {
      window.removeEventListener("message", onMsg);
    }
  } finally {
    dev.dispose();
  }
});
