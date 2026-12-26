// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { readSafeFrom } from "@pol/contract/routes";
import { appWords, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  channelSupportsEntry,
  contentAgenda,
  dayKey,
  entryChannelStates,
  mediaContactGroups,
  mergeTriageChannels,
  resolveMediaTileAttachment,
  shelfEntries,
  weekCells,
} from "../src/client/content.ts";
import { ContentHome } from "../src/client/content-home.tsx";
import { pickMaterialEditionLang } from "../src/client/manuscript.tsx";
import { PostPage } from "../src/client/page.tsx";
import {
  buildZuPostCityPayload,
  openZuPostChannels,
  openZuPostSidePanel,
  parseZuPostExtensionState,
  queueDraftsInZuPost,
  useZuPostExtensionState,
  type ZuPostExtensionLiveState,
} from "../src/client/zupost-bridge.ts";
import type { DraftTarget, MaterialItem, PostDraft, PostSnapshot, PublishedNote } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.UTC(2026, 11, 20, 10, 0, 0);

const BASE_DRAFT: PostDraft = {
  id: "draft-1",
  format: "short",
  title: "Morning Workshop",
  segments: [{ id: "s1", text: "Morning Workshop notes from Hall A.", media: [] }],
  targets: [],
  channel: "",
  insDark: false,
  insTheme: "paper",
  insCover: true,
  insFrame: "matte",
  xNumbered: false,
  caption: "",
  tag: "",
  pinned: false,
  event: "ev-1",
  from: ["did:zu:ada~m1"],
  updatedAt: NOW,
};

const RECAP_DRAFT: PostDraft = {
  ...BASE_DRAFT,
  id: "recap-abc123-en",
  workKind: "recap",
  format: "article",
  lang: "en",
  title: "Longevity Recap",
  lead: "Key takeaways.",
  blocks: [{ id: "b1", kind: "paragraph", text: "Body text." }],
  segments: [],
  from: ["did:zu:ada~recap1"],
};

const PHOTO_ITEM: MaterialItem = {
  id: "mat-photo-1",
  ref: "did:zu:ada~photo1",
  source: "archive",
  kind: "image",
  workKind: "photo",
  title: "Hall A Crowd",
  excerpt: "",
  cid: "bafy-photo-1",
  mime: "image/jpeg",
  eventRef: "ev-1",
  eventTitle: "Autumn Summit",
  eventStart: NOW,
  tags: [],
  at: NOW,
};

const DECK_ITEM: MaterialItem = {
  id: "mat-deck-1",
  ref: "did:zu:ada~deck1",
  source: "archive",
  kind: "file",
  workKind: "replay",
  title: "Keynote Slides",
  excerpt: "",
  posterCid: "bafy-poster-1",
  posterMime: "image/jpeg",
  eventRef: "ev-1",
  eventTitle: "Autumn Summit",
  eventStart: NOW - 1000,
  tags: [],
  at: NOW - 1000,
  deck: {
    key: "deck1",
    pages: 4,
    files: [{ cid: "bafy-slide-1", name: "slide-1.png", type: "image/png", size: 100 }],
    articles: [],
  },
};

const EMPTY_SNAP: PostSnapshot = {
  now: NOW,
  zoneMinutes: 0,
  cityDid: "did:zu:city",
  me: "did:zu:ada",
  aiAvailable: true,
  platforms: [
    { platform: "x", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
    { platform: "ins", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
  ],
  slotTimes: ["12:00", "17:00"],
  drafts: [BASE_DRAFT],
  posted: [],
  replies: [],
  loadingReplies: false,
  archiveMaterials: [PHOTO_ITEM, DECK_ITEM],
};

function emitExtensionState(payload: ZuPostExtensionLiveState) {
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      origin: window.location.origin,
      data: {
        channel: "zupost-city-bridge",
        direction: "from-extension",
        type: "ZUPOST_EXTENSION_STATE",
        payload,
      },
    }),
  );
}

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.zupostExtension;
  delete document.documentElement.dataset.zupostWorkspace;
  emitExtensionState({ channels: [], runs: [] });
});

function ExtensionStateProbe({ onRead }: { readonly onRead: (state: ZuPostExtensionLiveState) => void }) {
  const state = useZuPostExtensionState();
  onRead(state);
  return <div data-mode={String(Boolean(state.workspaceMode))} data-channels={state.channels.length} data-runs={state.runs.length} />;
}

test("parseZuPostExtensionState validates channels and runs and useZuPostExtensionState reacts to messages and dataset", async () => {
  expect(parseZuPostExtensionState(null)).toBeUndefined();
  const parsed = parseZuPostExtensionState({
    version: "0.3.0",
    workspaceMode: true,
    channels: [
      { id: "c1", channel: "substack", handle: "@zuchiangmai", source: "browser", label: "Substack" },
      { id: "", channel: "x", handle: "@bad" },
    ],
    runs: [
      {
        runId: "r1",
        draftId: "draft-1",
        title: "Morning Workshop",
        targets: [
          { id: "t1", channel: "substack", state: "queued", draftUrl: "https://substack.com/draft/1" },
          { id: "t2", channel: "x", state: "" },
        ],
      },
    ],
  });
  expect(parsed).toEqual({
    version: "0.3.0",
    workspaceMode: true,
    channels: [{ id: "c1", channel: "substack", handle: "@zuchiangmai", source: "browser", label: "Substack" }],
    runs: [
      {
        runId: "r1",
        draftId: "draft-1",
        title: "Morning Workshop",
        targets: [{ id: "t1", channel: "substack", state: "queued", draftUrl: "https://substack.com/draft/1" }],
      },
    ],
  });

  const seen: ZuPostExtensionLiveState[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(<ExtensionStateProbe onRead={(state) => seen.push(state)} />));
    await act(async () => {
      document.documentElement.dataset.zupostWorkspace = "post";
      emitExtensionState({
        version: "0.3.1",
        channels: [{ id: "b1", channel: "substack", handle: "@ada", source: "browser" }],
        runs: [{ runId: "run-9", draftId: "draft-1", title: "Morning Workshop", targets: [] }],
      });
    });
    const node = box.firstElementChild!;
    expect(node.getAttribute("data-mode")).toBe("true");
    expect(node.getAttribute("data-channels")).toBe("1");
    expect(node.getAttribute("data-runs")).toBe("1");
    expect(seen.length).toBeGreaterThanOrEqual(2);
  } finally {
    act(() => root.unmount());
  }
});

test("buildZuPostCityPayload chooses an entity with accounts when city has none and preserves city fallback when empty", () => {
  const emptyPayload = buildZuPostCityPayload(EMPTY_SNAP);
  expect((emptyPayload.session as { activeEntityId: string }).activeEntityId).toBe("city:main");

  const meOnlySnap: PostSnapshot = {
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "ada_zu",
        queued: 0,
        accounts: [{ platform: "x", id: "x-ada", handle: "ada_zu", name: "Ada", owner: "me", broken: false }],
      },
    ],
  };
  const mePayload = buildZuPostCityPayload(meOnlySnap);
  expect((mePayload.session as { activeEntityId: string }).activeEntityId).toBe("me:did:zu:ada");

  const delegatedOnlySnap: PostSnapshot = {
    ...EMPTY_SNAP,
    entities: [{ key: "longevity", name: "Longevity", accounts: [], since: NOW, by: "did:zu:ada", at: NOW, pending: false }],
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        handle: "team_zu",
        queued: 0,
        accounts: [
          { platform: "x", id: "x-del", handle: "team_zu", name: "Team", owner: "delegated", holder: "did:zu:editor", broken: false },
        ],
      },
    ],
  };
  const delPayload = buildZuPostCityPayload(delegatedOnlySnap);
  expect((delPayload.session as { activeEntityId: string }).activeEntityId).toBe("delegated:did:zu:editor");
});

test("openZuPostSidePanel, openZuPostChannels, and queueDraftsInZuPost emit expected bridge messages", () => {
  const spy = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  try {
    expect(openZuPostSidePanel({ draftId: "draft-1", eventId: "ev-1" })).toBe(true);
    expect(spy).toHaveBeenLastCalledWith(
      {
        channel: "zupost-city-bridge",
        direction: "from-city",
        type: "ZUPOST_OPEN_SIDEPANEL",
        draftId: "draft-1",
        eventId: "ev-1",
      },
      window.location.origin,
    );

    expect(openZuPostChannels("substack")).toBe(true);
    expect(spy).toHaveBeenLastCalledWith(
      {
        channel: "zupost-city-bridge",
        direction: "from-city",
        type: "ZUPOST_OPEN_SIDEPANEL",
        openChannels: true,
        payload: { channel: "substack" },
      },
      window.location.origin,
    );

    expect(openZuPostChannels()).toBe(true);
    expect(spy).toHaveBeenLastCalledWith(
      {
        channel: "zupost-city-bridge",
        direction: "from-city",
        type: "ZUPOST_OPEN_SIDEPANEL",
        openChannels: true,
      },
      window.location.origin,
    );

    expect(queueDraftsInZuPost([])).toBe(false);
    expect(queueDraftsInZuPost([BASE_DRAFT], [BASE_DRAFT], { autoQueue: true, eventId: "ev-1" })).toBe(true);
    const last = spy.mock.calls.at(-1)?.[0] as {
      type: string;
      draftIds: string[];
      drafts: { id: string }[];
      autoQueue: boolean;
      eventId: string;
    };
    expect(last.type).toBe("ZUPOST_QUEUE_BATCH");
    expect(last.draftIds).toEqual(["draft-1"]);
    expect(last.drafts.map((d) => d.id)).toEqual(["draft-1"]);
    expect(last.autoQueue).toBe(true);
    expect(last.eventId).toBe("ev-1");
  } finally {
    spy.mockRestore();
  }
});

test("triage helpers merge channels, resolve 3-state pills, exclude short X for Recap, and collect visual media", () => {
  expect(mergeTriageChannels([]).map((c) => c.channel)).toEqual(["x-article", "x", "substack", "linkedin", "bsky"]);

  const merged = mergeTriageChannels(
    [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [{ platform: "x", id: "x1", handle: "@zcm", name: "ZCM", owner: "me", broken: false }],
      },
    ],
    {
      channels: [
        { id: "sub1", channel: "substack", handle: "@zcm", source: "browser" },
        { id: "li1", channel: "linkedin-article", handle: "@zcm", source: "browser" },
      ],
      runs: [],
    },
  );
  expect(merged.map((c) => c.channel)).toEqual(["x-article", "x", "substack", "linkedin-article"]);

  const entries = shelfEntries([BASE_DRAFT, RECAP_DRAFT], []);
  const recapEntry = entries.find((e) => e.draft?.id === RECAP_DRAFT.id)!;
  expect(channelSupportsEntry(recapEntry, "x")).toBe(false);
  expect(channelSupportsEntry(recapEntry, "x-article")).toBe(true);
  expect(channelSupportsEntry(recapEntry, "substack")).toBe(true);
  expect(channelSupportsEntry(recapEntry, "medium")).toBe(true);
  expect(channelSupportsEntry(recapEntry, "linkedin-article")).toBe(true);
  expect(channelSupportsEntry(recapEntry, "linkedin")).toBe(false);

  const note: PublishedNote = {
    key: "note-1",
    cid: "bafy-n1",
    by: "did:zu:ada",
    at: NOW,
    pending: false,
    segments: ["Longevity Recap"],
    media: [],
    from: ["did:zu:ada~recap1"],
    receipts: [{ platform: "x-article", id: "xa1", url: "https://x.com/zcm/article/1" }],
  };
  const pills = entryChannelStates(recapEntry, merged, [note], {
    channels: [],
    runs: [
      {
        runId: "run-1",
        draftId: RECAP_DRAFT.id,
        title: "Longevity Recap",
        targets: [{ id: "t1", channel: "substack", state: "queued", draftUrl: "https://substack.com/draft/2" }],
      },
    ],
  });
  expect(Object.fromEntries(pills.map((p) => [p.channel, p.state]))).toEqual({
    "x-article": "sent",
    x: "unsupported",
    substack: "queued",
    "linkedin-article": "pending",
  });

  const mediaGroups = mediaContactGroups([PHOTO_ITEM, DECK_ITEM]);
  expect(mediaGroups).toHaveLength(1);
  expect(mediaGroups[0]?.items.map((m) => m.id)).toEqual(["mat-photo-1", "mat-deck-1"]);
  expect(resolveMediaTileAttachment(PHOTO_ITEM)?.cid).toBe("bafy-photo-1");
  expect(resolveMediaTileAttachment(DECK_ITEM)?.cid).toBe("bafy-poster-1");
});

test("ContentHome removes top-bar Link Account/ZuPost, exposes bottom-left Channel Accounts entry, drops podcast kind, and supports List/Matrix/Media triage", async () => {
  const onSettings = vi.fn();
  const onOpen = vi.fn(async () => {});
  const onQueueBatch = vi.fn(async () => {});
  const onComposeFromMedia = vi.fn(async () => {});
  const t = appWords("post");
  const audioItem: MaterialItem = {
    id: "mat-audio-1",
    ref: "did:zu:ada~audio1",
    source: "archive",
    kind: "audio",
    workKind: "audio",
    title: "Raw Recording",
    excerpt: "Audio source",
    tags: [],
    at: NOW,
  };
  const dupTitleItem: MaterialItem = {
    id: "mat-dup-1",
    ref: "did:zu:ada~dup1",
    source: "archive",
    kind: "video",
    workKind: "video",
    title: "Summit Opening",
    eventTitle: "Summit Opening",
    excerpt: "",
    tags: [],
    at: NOW,
  };
  expect(shelfEntries([BASE_DRAFT], [audioItem, dupTitleItem]).find((r) => r.source?.id === "mat-audio-1")).toBeUndefined();
  expect(shelfEntries([], [dupTitleItem])[0]?.subtitle).toBe("");
  const note: PublishedNote = {
    key: "n-recap",
    cid: "bafy-n",
    by: "did:zu:ada",
    at: NOW,
    pending: false,
    segments: ["Longevity Recap"],
    media: [],
    from: ["did:zu:ada~recap1"],
    receipts: [{ platform: "x-article", id: "1", url: "https://x.com/zcm/article/99" }],
  };
  const extState: ZuPostExtensionLiveState = {
    channels: [
      { id: "c1", channel: "x-article", handle: "@zcm", source: "browser" },
      { id: "c2", channel: "x", handle: "@zcm", source: "browser" },
      { id: "c3", channel: "substack", handle: "@zcm", source: "browser" },
    ],
    runs: [
      {
        runId: "r1",
        draftId: RECAP_DRAFT.id,
        title: "Longevity Recap",
        targets: [{ id: "t1", channel: "substack", state: "ready", draftUrl: "https://substack.com/draft/99" }],
      },
    ],
  };

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () =>
      root.render(
        <ContentHome
          appSwitcher={null}
          section="content"
          visible
          addingFile={false}
          change={() => {}}
          closed={false}
          installed
          platforms={EMPTY_SNAP.platforms}
          extensionState={extState}
          scope="me"
          scopes={[{ key: "me", title: "Ada" }]}
          chooseScope={() => {}}
          settings={onSettings}
          items={[PHOTO_ITEM, DECK_ITEM, audioItem]}
          previews={new Map()}
          drafts={[BASE_DRAFT, RECAP_DRAFT]}
          notes={[note]}
          now={NOW}
          zone={0}
          useFile={(cid) => (cid ? `blob:${cid}` : undefined)}
          onOpen={onOpen}
          onNew={async () => {}}
          onQueueBatch={onQueueBatch}
          onComposeFromMedia={onComposeFromMedia}
          onSent={() => {}}
          t={t}
          toast={() => {}}
        />,
      ),
    );

    expect(box.querySelector(".ps-home-actions .ps-bind")).toBeNull();
    expect(box.querySelector(".ps-home-actions .ps-accounts-btn")).toBeNull();
    expect(box.querySelector('[data-kind="podcast"]')).toBeNull();
    const accountsEntry = box.querySelector<HTMLButtonElement>(".ps-home-foot .ps-rail-accounts")!;
    expect(accountsEntry.textContent).toContain(t("Accounts"));
    expect(accountsEntry.querySelector(".ps-rail-count")?.textContent).toBe("3");
    expect(accountsEntry.querySelector(".ps-rail-live.is-active")?.textContent).toBe("1");
    await act(async () => accountsEntry.click());
    expect(onSettings).toHaveBeenCalledOnce();

    await act(async () => box.querySelector<HTMLButtonElement>(`[aria-label="${t("List")}"]`)!.click());
    const recapCard = box.querySelector<HTMLButtonElement>(`[data-entry="draft:${RECAP_DRAFT.id}"]`)!;
    expect(recapCard.querySelector('[data-channel="x"]')).toBeNull();
    expect(recapCard.querySelector('[data-channel="x-article"]')?.getAttribute("data-state")).toBe("sent");
    expect(recapCard.querySelector('[data-channel="substack"]')?.getAttribute("data-state")).toBe("ready");

    const check = box.querySelector<HTMLInputElement>(".ps-row-check")!;
    await act(async () => check.click());
    expect(onOpen).not.toHaveBeenCalled();
    expect(box.querySelector(".ps-batch-dock")).not.toBeNull();
    const queueBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-batch-dock button")].find(
      (b) => b.textContent === t("Queue in ZuPost"),
    )!;
    await act(async () => queueBtn.click());
    expect(onQueueBatch).toHaveBeenCalledOnce();

    const searchInput = box.querySelector<HTMLInputElement>('input[type="search"]')!;
    searchInput.focus();
    await act(async () => {
      searchInput.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    });
    expect(box.querySelector('[data-focused="true"]')).toBeNull();
    const bodyEl = box.querySelector<HTMLElement>(".ps-home-body")!;
    bodyEl.focus();
    await act(async () => {
      bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }));
    });
    expect(box.querySelector('[data-focused="true"]')).not.toBeNull();
    await act(async () => {
      bodyEl.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onOpen).toHaveBeenCalledOnce();

    await act(async () => box.querySelector<HTMLButtonElement>(`[aria-label="${t("Matrix")}"]`)!.click());
    expect(box.querySelector(".ps-matrix-table")).not.toBeNull();
    expect(box.querySelector('a.ps-pill.is-sent[href="https://x.com/zcm/article/99"]')).not.toBeNull();
    expect(box.querySelector(".ps-matrix-na")?.textContent).toBe("—");
    const queueEventBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-matrix-head button")].find(
      (b) => b.textContent === t("Queue Event"),
    )!;
    await act(async () => queueEventBtn.click());
    expect(onQueueBatch).toHaveBeenCalledTimes(2);

    await act(async () => box.querySelector<HTMLButtonElement>(`[aria-label="${t("Media")}"]`)!.click());
    const tiles = box.querySelectorAll<HTMLButtonElement>(".ps-media-tile");
    expect(tiles).toHaveLength(2);
    await act(async () => {
      tiles[0]!.click();
      tiles[1]!.click();
    });
    const toThreadBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-batch-dock button")].find(
      (b) => b.textContent === t("To Thread"),
    )!;
    await act(async () => toThreadBtn.click());
    expect(onComposeFromMedia).toHaveBeenCalledWith([PHOTO_ITEM, DECK_ITEM], "short");

    await act(async () => {
      tiles[0]!.click();
    });
    const newArticleBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-batch-dock button")].find(
      (b) => b.textContent === t("New Article"),
    )!;
    await act(async () => newArticleBtn.click());
    expect(onComposeFromMedia).toHaveBeenCalledWith([PHOTO_ITEM], "article");
  } finally {
    act(() => root.unmount());
  }
});

async function mountPostPage(
  snapshot: PostSnapshot,
  opts: {
    readonly search?: string;
    readonly sub?: string;
    readonly onPublish?: (draft: PostDraft) => void;
    readonly onSchedule?: (draft: PostDraft, runAt: number) => void;
    readonly onSave?: (draft: PostDraft) => void;
    readonly onPushXDraft?: (
      draftId: string,
      target?: DraftTarget,
    ) => Promise<{ readonly id: string; readonly url: string; readonly handle?: string }>;
    readonly onMarkSeen?: (uids: readonly string[]) => void;
    readonly onSendReply?: (uid: string, text: string) => void;
    readonly onSaveSlots?: (times: readonly string[]) => void;
    readonly onUnschedule?: (id: string) => void;
    readonly onDeleteDraft?: (id: string) => void;
    readonly persistDrafts?: boolean;
  } = {},
) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const studioCell = cell(snapshot);
  const went: string[] = [];
  const toasts: string[] = [];
  const t = appWords("post");
  const tSocial = domain("pol-services");
  await act(async () =>
    root.render(
      <PostPage
        {...standardKit({
          go: (to: string) => went.push(to),
          toast: (msg: string) => toasts.push(msg),
          useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
          useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
          useFile: (cid) => (cid ? `blob:${cid}` : undefined),
        })}
        usePanelInfo={hookOf({
          activePanelId: "post",
          app: "post",
          rest: opts.sub ?? "",
          missing: null,
          path: "/post",
          search: opts.search ?? "",
          hash: "",
          from: undefined,
          move: 0,
          moved: false,
          y: 0,
        })}
        sub={opts.sub ?? ""}
        useStudio={hookOf(studioCell)}
        useArticlePreviews={hookOf(new Map())}
        useNames={hookOf(cell({ of: (did: string) => did.slice(-3) }))}
        useSignIn={hookOf(cell(null))}
        clearSignIn={() => {}}
        createDraft={async () => "draft-created"}
        saveDraft={async (d) => {
          opts.onSave?.(d);
          if (!opts.persistDrafts) return;
          const cur = studioCell.getSnapshot();
          studioCell.set({ ...cur, drafts: cur.drafts.map((x) => (x.id === d.id ? d : x)) });
        }}
        duplicateDraft={async () => "draft-copy"}
        deleteDraft={async (id) => {
          opts.onDeleteDraft?.(id);
          if (!opts.persistDrafts) return;
          const cur = studioCell.getSnapshot();
          studioCell.set({ ...cur, drafts: cur.drafts.filter((x) => x.id !== id) });
        }}
        togglePinDraft={async () => {}}
        setSlotTimes={async (times) => {
          opts.onSaveSlots?.(times);
        }}
        attachFile={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
        saveCroppedMedia={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
        publishNow={async (d) => {
          opts.onPublish?.(d);
          return { sentCount: d.targets.length, errors: [], results: [] };
        }}
        scheduleAt={async (d, runAt) => {
          opts.onSchedule?.(d, runAt);
          return { sentCount: d.targets.length, errors: [] };
        }}
        unscheduleDraft={async (id) => {
          opts.onUnschedule?.(id);
        }}
        takeDownNote={async () => {}}
        refreshConnections={async () => {}}
        startPlatformAuth={async () => ({ kind: "oauth" })}
        connectPlatform={async () => {}}
        disconnectPlatform={async () => {}}
        setAccountGrant={async () => {}}
        revokeAccountGrant={async () => {}}
        openExternal={() => {}}
        tSocial={tSocial}
        refreshReplies={async () => {}}
        sendReply={async (entry, text) => {
          opts.onSendReply?.(entry.uid, text);
        }}
        markRepliesSeen={async (uids) => {
          opts.onMarkSeen?.(uids);
        }}
        polishSegment={async (text) => text}
        copyLink={async () => true}
        loadTapeQuotes={async () => []}
        updateMaterialPrefs={async () => {}}
        createDraftFromRefs={async () => "draft-from-ref"}
        createEventDraft={async () => "draft-from-event"}
        backTo={(fallback) => readSafeFrom(opts.search ?? "", fallback)}
        {...(opts.onPushXDraft ? { pushXArticleDraft: opts.onPushXDraft } : {})}
        t={t}
      />,
    ),
  );
  return { box, root, went, toasts };
}

test("Studio Prepare Drafts dispatches directly to ZuPost when browser channels exist without Pol OAuth accounts", async () => {
  const spy = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  document.documentElement.dataset.zupostExtension = "installed";
  try {
    for (const draft of [BASE_DRAFT, RECAP_DRAFT]) {
      const { box, root } = await mountPostPage({ ...EMPTY_SNAP, drafts: [draft] });
      try {
        await act(async () => {
          emitExtensionState({
            channels: [{ id: "sub-1", channel: "substack", handle: "@zcm", source: "browser" }],
            runs: [],
          });
        });
        await act(async () => box.querySelector<HTMLButtonElement>(".ps-home-card")!.click());
        spy.mockClear();
        const cta = box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!;
        expect(cta.textContent).toBe(appWords("post")("Publish"));
        await act(async () => cta.click());
        const submitBtn = document.querySelector<HTMLButtonElement>('[role="dialog"] .ps-pub-foot .ps-primary-cta')!;
        expect(submitBtn.textContent).toBe(appWords("post")("Prepare Drafts ({n})", { n: 1 }));
        await act(async () => submitBtn.click());
        const batchCalls = spy.mock.calls.filter(([data]) => data?.type === "ZUPOST_QUEUE_BATCH");
        expect(batchCalls).toHaveLength(1);
        expect(batchCalls[0]?.[0]?.draftIds).toEqual([draft.id]);
        expect(document.querySelector('[role="dialog"]')).toBeNull();
      } finally {
        act(() => {
          emitExtensionState({ channels: [], runs: [] });
          root.unmount();
        });
      }
    }
  } finally {
    spy.mockRestore();
  }
});

test("PostPage List Batch Dock materializes a source entry and dispatches ZUPOST_QUEUE_BATCH", async () => {
  const spy = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  document.documentElement.dataset.zupostExtension = "installed";
  const articleMat: MaterialItem = {
    id: "arc:art-1",
    ref: "did:zu:ada~art1",
    source: "archive",
    kind: "text",
    workKind: "article",
    title: "Archive Essay",
    excerpt: "Short summary.",
    tags: [],
    at: NOW,
    article: { workKey: "art1", kind: "article", pages: 1, articles: [{ lang: "en", cid: "c1", size: 10 }] },
  };
  const createFromDeck = vi.fn(async () => "draft-from-deck");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () =>
      root.render(
        <PostPage
          {...standardKit({
            go: () => {},
            toast: () => {},
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
            useFile: (cid) => (cid ? `blob:${cid}` : undefined),
          })}
          sub=""
          useStudio={hookOf(cell({ ...EMPTY_SNAP, drafts: [], archiveMaterials: [articleMat] }))}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (did: string) => did.slice(-3) }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "draft-created"}
          createDraftFromDeck={createFromDeck}
          saveDraft={async () => {}}
          duplicateDraft={async () => "draft-copy"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
          saveCroppedMedia={async () => ({ cid: "bafy1", mime: "image/jpeg", origin: "local" })}
          publishNow={async () => ({ sentCount: 0, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 0, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={domain("pol-services")}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "draft-from-ref"}
          createEventDraft={async () => "draft-from-event"}
          backTo={(fallback) => fallback}
          t={appWords("post")}
        />,
      ),
    );
    const t = appWords("post");
    await act(async () => box.querySelector<HTMLButtonElement>(`[aria-label="${t("List")}"]`)?.click());
    await act(async () => box.querySelector<HTMLInputElement>(".ps-row-check")?.click());
    spy.mockClear();
    const queueBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-batch-dock button")].find(
      (b) => b.textContent === t("Queue in ZuPost"),
    );
    await act(async () => queueBtn?.click());
    expect(createFromDeck).toHaveBeenCalledOnce();
    const batchCalls = spy.mock.calls.filter(([data]) => data?.type === "ZUPOST_QUEUE_BATCH");
    expect(batchCalls).toHaveLength(1);
    expect(batchCalls[0]?.[0]?.draftIds).toEqual(["draft-from-deck"]);
  } finally {
    act(() => root.unmount());
    spy.mockRestore();
  }
});

test("Studio back button returns to safe ?from= route when entered directly and rejects unsafe // routes", async () => {
  const safe = await mountPostPage(EMPTY_SNAP, { search: "?from=/archive&draft=draft-1" });
  try {
    await act(async () => {});
    const backBtn = safe.box.querySelector<HTMLButtonElement>(".ps-writing-head button")!;
    expect(backBtn.textContent).toContain(appWords("post")("Back"));
    await act(async () => backBtn.click());
    expect(safe.went).toEqual(["/archive"]);
  } finally {
    act(() => safe.root.unmount());
  }

  const unsafe = await mountPostPage(EMPTY_SNAP, { search: "?from=//evil.example/steal&draft=draft-1" });
  try {
    await act(async () => {});
    const backBtn = unsafe.box.querySelector<HTMLButtonElement>(".ps-writing-head button")!;
    await act(async () => backBtn.click());
    expect(unsafe.went).toEqual(["/post"]);
    expect(unsafe.box.querySelector(".ps-home")).not.toBeNull();
  } finally {
    act(() => unsafe.root.unmount());
  }
});

test("bottom-left Channel Accounts opens dedicated AccountsPage, legacy shell and Publish are gone, and editor Schedule only shows for API short posts", async () => {
  const spy = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const t = appWords("post");
  const snapWithApi: PostSnapshot = {
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [{ platform: "x", id: "x-1", handle: "zcm_api", name: "ZCM", owner: "me", broken: false }],
      },
      { platform: "bsky", available: true, known: true, connected: false, broken: false, authKind: "password", queued: 0, accounts: [] },
      { platform: "threads", available: true, known: true, connected: false, broken: false, authKind: "oauth", queued: 0, accounts: [] },
      { platform: "farcaster", available: true, known: true, connected: false, broken: false, authKind: "signer", queued: 0, accounts: [] },
    ],
    drafts: [
      { ...BASE_DRAFT, targets: [{ platform: "x", owner: "me", account: "x-1" }] },
      { ...RECAP_DRAFT, targets: [{ platform: "x", owner: "me", account: "x-1" }] },
    ],
  };

  const mounted = await mountPostPage(snapWithApi);
  try {
    expect(mounted.box.querySelector(".ps-topbar")).toBeNull();
    expect(mounted.box.querySelector(".ps-nav-btn")).toBeNull();
    expect(mounted.box.querySelector(".ps-home-actions .ps-bind")).toBeNull();
    expect(mounted.box.textContent).not.toContain("Publish");

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-home-foot .ps-rail-accounts")!.click());
    expect(mounted.went).toContain("/post/accounts");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const page = mounted.box.querySelector<HTMLElement>(".ps-accounts-page")!;
    expect(page).not.toBeNull();
    expect(page.querySelector(".ps-setup-card")?.textContent).toContain(t("Checking…"));
    await vi.waitFor(() => expect(page.querySelector(".ps-setup-card")?.textContent).toContain(t("Not installed")));
    expect(page.querySelector(".ps-setup-card")?.textContent).toContain(t("Check Again"));
    expect(page.querySelector(".ps-setup-card a")?.textContent).toContain(t("Install"));
    expect(page.querySelectorAll(".ps-platform-card")).toHaveLength(10);
    expect(page.querySelectorAll(".ps-account-card")).toHaveLength(1);
    expect(page.querySelector('[data-platform="fb"] [data-mode="api"]')).not.toBeNull();
    expect(page.querySelector('[data-platform="fb"] [data-mode="browser"]')).toBeNull();
    expect(page.querySelector('[data-platform="substack"] [data-mode="api"]')).toBeNull();
    expect(page.querySelector('[data-platform="substack"] [data-mode="browser"]')).not.toBeNull();
    expect(page.querySelector('[data-platform="x"] [data-mode="api"]')).not.toBeNull();
    expect(page.querySelector('[data-platform="x"] [data-mode="browser"]')).not.toBeNull();
    expect(page.textContent).not.toContain("Step 1 · ZuPost");
    expect(page.textContent).not.toContain("Not available yet");
    expect(page.textContent).not.toContain("Unavailable");
    expect(page.textContent).not.toContain("Share with city team");
    expect(page.querySelectorAll('[data-source="api"] .ps-source-tag')[0]?.textContent).toBe(t("API"));
    expect(page.textContent).toContain(t("Permissions…"));

    const bskyApiBtn = page.querySelector<HTMLButtonElement>('[data-platform="bsky"] [data-mode="api"]')!;
    await act(async () => bskyApiBtn.click());
    expect(page.querySelector(".ps-acct-cred-card")).not.toBeNull();
    expect(mounted.toasts.filter((msg) => msg.includes("ZuPost"))).toHaveLength(0);
    await act(async () => page.querySelector<HTMLButtonElement>(".ps-acct-cred-actions .ps-accounts-secondary")!.click());

    spy.mockClear();
    const subAddBeforeInstall = page.querySelector<HTMLButtonElement>('[data-platform="substack"] [data-mode="browser"]')!;
    await act(async () => subAddBeforeInstall.click());
    expect(spy.mock.calls.filter(([data]) => data?.type === "ZUPOST_OPEN_SIDEPANEL")).toHaveLength(0);
    expect(mounted.toasts.at(-1)).toBe(t("Install ZuPost to connect browser accounts."));
    expect(document.activeElement).toBe(page.querySelector('[data-zupost-card="true"]'));

    document.documentElement.dataset.zupostExtension = "installed";
    await act(async () => {
      window.dispatchEvent(new Event("zupost:ready"));
      emitExtensionState({
        version: "0.4.2",
        workspaceMode: true,
        channels: [
          { id: "x-b-1", channel: "x", handle: "@zcm_x_browser", source: "browser" },
          { id: "sub-1", channel: "substack", handle: "@zcm_sub", source: "browser" },
        ],
        runs: [{ runId: "r-1", draftId: "draft-1", title: "Run", targets: [{ id: "t1", channel: "substack", state: "queued" }] }],
      });
    });
    expect(page.querySelector(".ps-setup-card")?.textContent).toContain("v0.4.2");
    expect(page.querySelector(".ps-setup-card")?.textContent).toContain(t("{n} active", { n: 1 }));
    expect(page.querySelectorAll(".ps-account-card")).toHaveLength(3);
    expect(page.querySelectorAll('.ps-account-card[data-platform="x"]')).toHaveLength(2);
    expect(page.querySelectorAll('[data-source="browser"] .ps-source-tag')[0]?.textContent).toBe(t("Browser"));

    spy.mockClear();
    const xCard = page.querySelector<HTMLElement>('.ps-platform-card[data-platform="x"]');
    if (!xCard) throw new Error("Missing X card");
    const xButton = xCard.querySelector<HTMLButtonElement>('[data-mode="browser"]');
    if (!xButton) throw new Error("Missing browser button");
    const recovery = t("If the form didn’t open, refresh this page or open ZuPost from the toolbar and choose Channels → Add Channel.");
    const clickX = async () => {
      await act(async () => xButton.click());
      expect(xButton.textContent).toBe(t("Opening ZuPost…"));
      const message = spy.mock.calls.at(-1)?.[0];
      expect(message).toMatchObject({ reqId: expect.any(String), payload: { channel: "x" } });
      return message.reqId;
    };
    const result = (reqId: string, status = "ready", target = "x", origin = window.location.origin) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          source: window,
          origin,
          data: { channel: "zupost-city-bridge", direction: "from-extension", type: "ZUPOST_CHANNELS_RESULT", target, reqId, status },
        }),
      );
    };
    const first = await clickX();
    const second = await clickX();
    expect(first).not.toBe(second);
    await act(async () => {
      result(first);
      result(second, "ready", "medium");
      result(second, "ready", "x", "https://example.org");
    });
    expect(xButton.textContent).toBe(t("Opening ZuPost…"));
    await act(async () => result(second));
    expect(xButton.textContent).toContain(t("Browser (ZuPost)"));
    const failed = await clickX();
    await act(async () => result(failed, "failed"));
    expect(xCard.textContent).toContain(recovery);
    vi.useFakeTimers();
    try {
      const old = await clickX();
      await act(async () => vi.advanceTimersByTime(5000));
      expect(xCard.textContent).toContain(recovery);
      expect(page.querySelector(".ps-setup-card")?.textContent).not.toContain("v0.4.2");
      await act(async () => {
        result(old);
        emitExtensionState({ version: "0.4.2", workspaceMode: true, channels: [], runs: [] });
      });
      expect(page.querySelector(".ps-setup-card")?.textContent).toContain("v0.4.2");
      const retry = await clickX();
      await act(async () => result(retry));
      expect(xCard.textContent).not.toContain(recovery);
    } finally {
      vi.useRealTimers();
    }
    const subAdd = page.querySelector<HTMLButtonElement>('[data-platform="substack"] [data-mode="browser"]')!;
    await act(async () => subAdd.click());
    expect(spy).toHaveBeenLastCalledWith(
      {
        channel: "zupost-city-bridge",
        direction: "from-city",
        type: "ZUPOST_OPEN_SIDEPANEL",
        openChannels: true,
        reqId: expect.any(String),
        payload: { channel: "substack" },
      },
      window.location.origin,
    );

    await act(async () => page.querySelector<HTMLButtonElement>(".ps-accounts-head button")!.click());
    expect(mounted.box.querySelector(".ps-home")).not.toBeNull();

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${BASE_DRAFT.id}"]`)!.click());
    expect(mounted.box.querySelector(".ps-writing-head")?.textContent).not.toContain(t("Schedule…"));
    expect(mounted.box.querySelector(".ps-writing-head")?.textContent).toContain(t("Publish"));

    const publishBtn = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-writing-head button")].find(
      (b) => b.textContent === t("Publish"),
    )!;
    await act(async () => publishBtn.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(t("Browser (ZuPost)"));
    expect(dialog.textContent).toContain(t("Cloud Schedule"));
    expect(dialog.textContent).toContain(t("API Now"));
    expect(dialog.textContent).toContain("@zcm_api");
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] .ui-sheet-close')?.click());

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-writing-head button")!.click());
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${RECAP_DRAFT.id}"]`)!.click());
    const recapPubBtn = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-writing-head button")].find(
      (b) => b.textContent === t("Publish"),
    )!;
    await act(async () => recapPubBtn.click());
    const recapDialog = document.querySelector('[role="dialog"]')!;
    expect(recapDialog.textContent).toContain("X Article");
    const modeBtns = [...recapDialog.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")];
    expect(modeBtns[1]?.disabled).toBe(false);
    expect(modeBtns[2]?.disabled).toBe(false);
    expect(recapDialog.textContent).not.toContain(t("Short posts only"));
    await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] .ui-sheet-close')?.click());
  } finally {
    delete document.documentElement.dataset.zupostExtension;
    delete document.documentElement.dataset.zupostWorkspace;
    act(() => {
      emitExtensionState({ channels: [], runs: [] });
      mounted.root.unmount();
    });
    spy.mockRestore();
  }

  const noAccount = await mountPostPage({ ...EMPTY_SNAP, drafts: [BASE_DRAFT] });
  try {
    await act(async () => noAccount.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${BASE_DRAFT.id}"]`)!.click());
    await act(async () => noAccount.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const manageBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .ps-pub-link')].find(
      (b) => b.textContent === t("Manage Accounts"),
    )!;
    await act(async () => manageBtn.click());
    expect(noAccount.box.querySelector(".ps-accounts-page")).not.toBeNull();
  } finally {
    act(() => noAccount.root.unmount());
  }
});

test("AccountsPage detects ZuPost first, offers Check Again when missing, and auto-connects when installed", async () => {
  vi.useFakeTimers();
  const spy = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const t = appWords("post");
  const mounted = await mountPostPage(EMPTY_SNAP, { sub: "accounts" });
  try {
    const page = mounted.box.querySelector<HTMLElement>(".ps-accounts-page")!;
    const card = page.querySelector<HTMLElement>('[data-zupost-card="true"]')!;
    expect(card.textContent).toContain(t("Checking…"));
    expect(card.textContent).not.toContain(t("Not installed"));
    expect(spy.mock.calls.some(([data]) => data?.type === "ZUPOST_REQUEST_EXTENSION_STATE")).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(550);
    });
    expect(card.textContent).toContain(t("Not installed"));
    expect(card.textContent).toContain(t("Install"));
    expect(card.querySelector<HTMLAnchorElement>(".ps-accounts-cta")?.getAttribute("href")).toBe(
      "https://chromewebstore.google.com/detail/zupost/mjbnpdpglidodmhpfkealfefkohbkobc",
    );
    const checkAgainBtn = [...card.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === t("Check Again"))!;
    expect(checkAgainBtn).toBeTruthy();

    await act(async () => {
      checkAgainBtn.click();
    });
    expect(card.textContent).toContain(t("Checking…"));

    spy.mockClear();
    document.documentElement.dataset.zupostExtension = "installed";
    await act(async () => {
      window.dispatchEvent(new Event("zupost:ready"));
    });
    expect(card.textContent).toContain(t("Connecting…"));
    expect(spy.mock.calls.some(([data]) => data?.type === "ZUPOST_REQUEST_EXTENSION_STATE")).toBe(true);

    await act(async () => {
      emitExtensionState({ version: "0.4.5", workspaceMode: true, channels: [], runs: [] });
    });
    expect(card.textContent).toContain("v0.4.5");
    expect(card.textContent).toContain(t("Connected"));
    expect(card.textContent).toContain(t("Open Panel"));
  } finally {
    delete document.documentElement.dataset.zupostExtension;
    delete document.documentElement.dataset.zupostWorkspace;
    act(() => {
      emitExtensionState({ channels: [], runs: [] });
      mounted.root.unmount();
    });
    spy.mockRestore();
    vi.useRealTimers();
  }
});

test("Replies shelf shows unread badge and marks seen; Calendar shelf manages schedule queue; + New includes Audio without Podcast tab", async () => {
  const seen: string[] = [];
  const sentReplies: Array<[string, string]> = [];
  const published: string[] = [];
  const unscheduled: string[] = [];
  const t = appWords("post");
  const snap: PostSnapshot = {
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [{ platform: "x", id: "x-1", handle: "zcm_api", name: "ZCM", owner: "me", broken: false }],
      },
    ],
    drafts: [
      {
        ...BASE_DRAFT,
        scheduledAt: NOW + 7_200_000,
        targets: [{ platform: "x", owner: "me", account: "x-1" }],
        outcomes: [{ platform: "x", owner: "me", account: "x-1", state: "partial", sent: 1, total: 2, error: "rate limit" }],
      },
    ],
    posted: [
      {
        key: "note-with-id-match",
        cid: "bafy-note-1",
        by: "did:zu:ada",
        at: NOW - 3_600_000,
        pending: false,
        segments: ["Published workshop thread"],
        media: [],
        receipts: [{ platform: "x", id: "p1", url: "https://x.com/zcm_api/status/p1", handle: "zcm_api" }],
      },
      {
        key: "note-with-url-match",
        cid: "bafy-note-2",
        by: "did:zu:ada",
        at: NOW - 7_200_000,
        pending: false,
        segments: ["URL matched article"],
        media: [],
        receipts: [{ platform: "x", id: "other-id", url: "https://x.com/zcm_api/status/url-post" }],
      },
      {
        key: "note-no-comments",
        cid: "bafy-note-3",
        by: "did:zu:ada",
        at: NOW - 10_800_000,
        pending: false,
        segments: ["Quiet announcement"],
        media: [],
        receipts: [{ platform: "x", id: "p-quiet", url: "https://x.com/zcm_api/status/p-quiet" }],
      },
    ],
    replies: [
      {
        uid: "x:r1",
        platform: "x",
        owner: "me",
        account: "x-1",
        id: "r1",
        postId: "p1",
        authorName: "Bob",
        authorHandle: "@bob",
        text: "Nice workshop",
        at: NOW,
      },
      {
        uid: "x:r2",
        platform: "x",
        owner: "me",
        account: "x-1",
        id: "r2",
        postId: "unlinked-id",
        url: "https://x.com/zcm_api/status/url-post/",
        authorName: "Cara",
        authorHandle: "@cara",
        text: "Great read",
        at: NOW - 1000,
      },
    ],
  };

  const mounted = await mountPostPage(snap, {
    onPublish: (d) => published.push(d.id),
    onMarkSeen: (uids) => seen.push(...uids),
    onSendReply: (uid, text) => sentReplies.push([uid, text]),
    onUnschedule: (id) => unscheduled.push(id),
  });
  try {
    expect(mounted.box.querySelector(".ps-kind")?.textContent).not.toContain(t("Podcast"));
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-home-new")!.click());
    expect(document.querySelector(".ps-home-menu")?.textContent).toContain(t("Audio"));
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-home-new")!.click());

    const repliesNav = mounted.box.querySelector<HTMLButtonElement>('[data-section="replies"]')!;
    expect(repliesNav.querySelector("small")?.textContent).toBe("2");
    await act(async () => repliesNav.click());
    expect(mounted.box.querySelector(".ps-home-actions .ps-home-new")).toBeNull();
    expect(mounted.box.querySelector(".ps-home-actions")?.textContent).toContain(t("Refresh"));

    const postRows = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-replies-post-row")];
    expect(postRows).toHaveLength(3);
    expect(postRows[0]?.textContent).toContain("Published workshop thread");
    expect(postRows[0]?.querySelector(".ps-replies-count")?.textContent).toContain("1");
    expect(postRows[1]?.textContent).toContain("URL matched article");
    expect(postRows[1]?.querySelector(".ps-replies-count")?.textContent).toContain("1");
    expect(mounted.box.querySelector(".ps-replies-origin-text")?.textContent).toBe("Published workshop thread");

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-replies-comment-body")!.click());
    expect(seen).toEqual(["x:r1"]);
    const replyArea = mounted.box.querySelector<HTMLTextAreaElement>(".ps-shelf-reply-textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(replyArea, "Thanks Bob!");
      replyArea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      mounted.box
        .querySelector<HTMLFormElement>(".ps-replies-inline-form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(sentReplies).toEqual([["x:r1", "Thanks Bob!"]]);

    const withCommentsBtn = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-replies-filter-bar .ps-shelf-reply-pill")].find(
      (b) => b.textContent === t("With comments"),
    )!;
    await act(async () => withCommentsBtn.click());
    expect(mounted.box.querySelectorAll(".ps-replies-post-row")).toHaveLength(2);
    await act(async () => withCommentsBtn.click());
    await act(async () => mounted.box.querySelectorAll<HTMLButtonElement>(".ps-replies-post-row")[2]!.click());
    expect(mounted.box.querySelector(".ps-replies-comments")?.textContent).toContain(t("No comments yet."));

    const unscheduledEventEntry = shelfEntries(
      [{ ...RECAP_DRAFT, updatedAt: NOW - 86_400_000 }],
      [
        { ...PHOTO_ITEM, eventStart: NOW - 86_400_000, at: NOW - 86_400_000 },
        { ...DECK_ITEM, eventStart: NOW - 86_400_000, at: NOW - 86_400_000 },
      ],
    );
    const scheduledDraft: PostDraft = { ...BASE_DRAFT, id: "d-sched", scheduledAt: NOW + 7_200_000 };
    const cancelledDraft: PostDraft = { ...BASE_DRAFT, id: "d-cancel", withdrawn: true, scheduledAt: NOW + 2 * 86_400_000 };
    const failedDraft: PostDraft = {
      ...BASE_DRAFT,
      id: "d-fail",
      scheduledAt: NOW + 3 * 86_400_000,
      outcomes: [{ platform: "x", owner: "me", account: "x-1", state: "failed", error: "429" }],
    };
    const unknownDraft: PostDraft = {
      ...BASE_DRAFT,
      id: "d-unk",
      scheduledAt: NOW + 4 * 86_400_000,
      outcomes: [{ platform: "x", owner: "me", account: "x-1", state: "undelivered" }],
    };
    const sentNote: PublishedNote = {
      key: "note-cal-1",
      cid: "bafy-cal-1",
      by: "did:zu:ada",
      at: NOW + 86_400_000,
      pending: false,
      segments: ["Published update"],
      media: [],
      receipts: [{ platform: "x", id: "1", url: "https://x.com/1" }],
    };
    const pendingNote: PublishedNote = { ...sentNote, key: "note-cal-2", at: NOW + 5 * 86_400_000, pending: true };
    const extRuns: ZuPostExtensionLiveState = {
      channels: [],
      runs: [
        { runId: "r-run", title: "Live run", at: NOW + 6 * 86_400_000, targets: [{ id: "t1", channel: "substack", state: "filling" }] },
        {
          runId: "r-err",
          title: "Failed run",
          at: NOW + 7 * 86_400_000,
          targets: [{ id: "t2", channel: "x", state: "error", error: "net" }],
        },
        { runId: "r-skip", title: "Skipped run", at: NOW + 8 * 86_400_000, targets: [{ id: "t3", channel: "bsky", state: "skipped" }] },
        {
          runId: "r-ready",
          title: "Ready run",
          at: NOW + 9 * 86_400_000,
          targets: [{ id: "t4", channel: "medium", state: "draft-ready" }],
        },
        {
          runId: "r-pub",
          title: "Done run",
          at: NOW + 10 * 86_400_000,
          targets: [{ id: "t5", channel: "x", state: "published", publishedUrl: "https://x.com/2" }],
        },
      ],
    };
    const agenda = contentAgenda(
      [...unscheduledEventEntry, ...shelfEntries([scheduledDraft, failedDraft, unknownDraft], [])],
      [sentNote, pendingNote],
      0,
      extRuns,
      NOW,
      [cancelledDraft],
    );
    expect(agenda.get(dayKey(NOW - 86_400_000, 0))).toBeUndefined();
    expect(agenda.get(dayKey(NOW + 7_200_000, 0))?.map((i) => i.status)).toEqual(["scheduled"]);
    expect(agenda.get(dayKey(NOW + 86_400_000, 0))?.map((i) => i.status)).toEqual(["published"]);
    expect(agenda.get(dayKey(NOW + 2 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["cancelled"]);
    expect(agenda.get(dayKey(NOW + 3 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["failed"]);
    expect(agenda.get(dayKey(NOW + 4 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["unverified"]);
    expect(agenda.get(dayKey(NOW + 5 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["unverified"]);
    expect(agenda.get(dayKey(NOW + 6 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["running"]);
    expect(agenda.get(dayKey(NOW + 7 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["failed"]);
    expect(agenda.get(dayKey(NOW + 8 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["cancelled"]);
    expect(agenda.get(dayKey(NOW + 9 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["unverified"]);
    expect(agenda.get(dayKey(NOW + 10 * 86_400_000, 0))?.map((i) => i.status)).toEqual(["published"]);
    expect(weekCells("2026-12-20")).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
    ]);

    await act(async () => mounted.box.querySelector<HTMLButtonElement>('[data-section="calendar"]')!.click());
    expect(mounted.box.textContent).not.toContain(t("Events & Posts"));
    expect(mounted.box.textContent).not.toContain(t("Posts Only"));
    expect(mounted.box.querySelector(".ps-calendar-line.event")).toBeNull();
    expect(mounted.box.querySelectorAll(".ps-cal-legend [data-legend]")).toHaveLength(6);
    const weekBtn = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-calendar-bar button")].find(
      (b) => b.textContent === t("Week"),
    )!;
    await act(async () => weekBtn.click());
    expect(mounted.box.querySelectorAll(".ps-month-grid.is-week .ps-cal-cell")).toHaveLength(7);
    const panel = mounted.box.querySelector<HTMLElement>(".ps-shelf-panel")!;
    expect(panel.textContent).toContain(t("Slot Times"));
    expect(panel.textContent).toContain(t("Reschedule"));
    expect(panel.textContent).toContain(t("Withdraw"));
    expect(panel.textContent).toContain(t("Resume"));

    const resumeBtn = [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === t("Resume"))!;
    await act(async () => resumeBtn.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("@zcm_api");
    expect(published).toEqual([]);
    const confirmBtn = document.querySelector<HTMLButtonElement>('[role="dialog"] .ps-primary-cta')!;
    await act(async () => confirmBtn.click());
    expect(published).toEqual([BASE_DRAFT.id]);

    const withdrawBtn = [...panel.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === t("Withdraw"))!;
    await act(async () => withdrawBtn.click());
    expect(unscheduled).toEqual([BASE_DRAFT.id]);
  } finally {
    act(() => mounted.root.unmount());
  }
});

test("PublishSheet supports Cloud Schedule and API Now submissions for short posts", async () => {
  const scheduled: { id: string; runAt: number }[] = [];
  const published: string[] = [];
  const t = appWords("post");
  const snap: PostSnapshot = {
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [{ platform: "x", id: "x-1", handle: "zcm_api", name: "ZCM", owner: "me", broken: false }],
      },
    ],
    drafts: [{ ...BASE_DRAFT, targets: [{ platform: "x", owner: "me", account: "x-1" }] }],
  };
  const mounted = await mountPostPage(snap, {
    onSchedule: (d, runAt) => scheduled.push({ id: d.id, runAt }),
    onPublish: (d) => published.push(d.id),
  });
  try {
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${BASE_DRAFT.id}"]`)!.click());
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const modeBtns = [...dialog.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")];

    await act(async () => modeBtns[1]!.click());
    const schedSubmit = dialog.querySelector<HTMLButtonElement>(".ps-pub-foot .ps-primary-cta")!;
    expect(schedSubmit.textContent).toBe(t("Schedule ({n})", { n: 1 }));
    await act(async () => schedSubmit.click());
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]?.id).toBe(BASE_DRAFT.id);

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog2 = document.querySelector('[role="dialog"]')!;
    const modeBtns2 = [...dialog2.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")];
    await act(async () => modeBtns2[2]!.click());
    const apiSubmit = dialog2.querySelector<HTMLButtonElement>(".ps-pub-foot .ps-primary-cta")!;
    expect(apiSubmit.textContent).toBe(t("Publish to 1 Account"));
    await act(async () => apiSubmit.click());
    expect(published).toEqual([BASE_DRAFT.id]);
  } finally {
    act(() => mounted.root.unmount());
  }
});

test("multilingual editions collapse into one ContentHome row, switch/add inside editor, and assign per-account language in PublishSheet", async () => {
  const saved: PostDraft[] = [];
  const publishedDrafts: PostDraft[] = [];
  const spy = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const t = appWords("post");
  const enDraft: PostDraft = {
    ...BASE_DRAFT,
    id: "work-en",
    format: "article",
    workKind: "article",
    lang: "en",
    editionSource: "did:zu:ada~work",
    from: ["did:zu:ada~work"],
    title: "English Edition",
    lead: "English lead.",
    blocks: [{ id: "be", kind: "paragraph", text: "EN body" }],
    segments: [],
  };
  const zhDraft: PostDraft = {
    ...enDraft,
    id: "work-zh",
    lang: "zh-Hans",
    title: "中文版本",
    lead: "中文导语。",
    blocks: [{ id: "bz", kind: "paragraph", text: "ZH body" }],
  };
  const grouped = shelfEntries([enDraft, zhDraft], [], undefined, "en");
  expect(grouped).toHaveLength(1);
  expect(grouped[0]?.languages).toEqual(["en", "zh-Hans"]);

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const studioCell = cell<PostSnapshot>({
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [
          { platform: "x", id: "x-en", handle: "zcm_en", name: "ZCM EN", owner: "me", broken: false },
          { platform: "x", id: "x-zh", handle: "zcm_zh", name: "ZCM ZH", owner: "me", broken: false },
        ],
      },
    ],
    drafts: [enDraft, zhDraft],
  });
  document.documentElement.dataset.zupostExtension = "installed";
  document.documentElement.dataset.zupostEditions = "1";
  try {
    await act(async () =>
      root.render(
        <PostPage
          {...standardKit({
            go: () => {},
            toast: () => {},
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
            useFile: (cid) => (cid ? `blob:${cid}` : undefined),
          })}
          usePanelInfo={hookOf({
            activePanelId: "post",
            app: "post",
            rest: "",
            missing: null,
            path: "/post",
            search: "",
            hash: "",
            from: undefined,
            move: 0,
            moved: false,
            y: 0,
          })}
          sub=""
          useStudio={hookOf(studioCell)}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (did: string) => did.slice(-3) }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "work-ja"}
          saveDraft={async (d) => {
            saved.push(d);
            const cur = studioCell.getSnapshot();
            const exists = cur.drafts.some((x) => x.id === d.id);
            studioCell.set({
              ...cur,
              drafts: exists ? cur.drafts.map((x) => (x.id === d.id ? d : x)) : [...cur.drafts, d],
            });
          }}
          duplicateDraft={async () => "copy"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "c1", mime: "image/jpeg", origin: "local" })}
          saveCroppedMedia={async () => ({ cid: "c1", mime: "image/jpeg", origin: "local" })}
          publishNow={async (d) => {
            publishedDrafts.push(d);
            return { sentCount: 1, errors: [], results: [] };
          }}
          scheduleAt={async () => ({ sentCount: 0, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={domain("pol-services")}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "d-ref"}
          createEventDraft={async () => "d-ev"}
          backTo={(fb) => fb}
          t={t}
        />,
      ),
    );
    expect(box.querySelector(".ps-language")).toBeNull();
    expect(box.querySelectorAll(".ps-home-card")).toHaveLength(1);
    expect(box.querySelector(".ps-lang-pills")?.getAttribute("data-langs")).toBe("en,zh-Hans");

    await act(async () => box.querySelector<HTMLButtonElement>(".ps-home-card")!.click());
    const tabs = [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar [role='tab']")];
    expect(tabs).toHaveLength(2);
    await act(async () => tabs[1]!.click());
    expect(tabs[1]?.getAttribute("aria-current")).toBe("true");

    const addLangBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar button")].find((b) =>
      b.textContent?.includes(t("Add Language")),
    )!;
    await act(async () => addLangBtn.click());
    const jaBtn = [...document.querySelectorAll<HTMLButtonElement>(".ps-edition-add-menu button")].find((b) => b.textContent === "日本語")!;
    await act(async () => jaBtn.click());
    const addedDraft = saved.at(-1)!;
    expect(addedDraft.lang).toBe("ja");
    expect(addedDraft.editionSource).toBe("did:zu:ada~work");
    expect(addedDraft.title).toBe("");
    expect(addedDraft.subtitle).toBe("");
    expect(addedDraft.lead).toBe("");
    expect(addedDraft.blocks).toEqual([]);
    expect(addedDraft.segments).toEqual([]);
    const withEmptyJa = shelfEntries([enDraft, zhDraft, addedDraft], [], undefined, "ja");
    expect(withEmptyJa).toHaveLength(1);
    expect(withEmptyJa[0]?.title).toBe("English Edition");
    expect([...(withEmptyJa[0]?.languages ?? [])].sort()).toEqual(["en", "ja", "zh-Hans"]);

    const updatedTabs = [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar [role='tab']")];
    expect(updatedTabs).toHaveLength(3);
    await act(async () => updatedTabs.find((el) => el.textContent?.includes("English"))!.click());

    await act(async () => box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const selects = [...dialog.querySelectorAll<HTMLSelectElement>(".ps-pub-select")];
    expect(selects).toHaveLength(2);
    await act(async () => {
      selects[0]!.value = "work-en";
      selects[0]!.dispatchEvent(new Event("change", { bubbles: true }));
      selects[1]!.value = "work-zh";
      selects[1]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const formatBtns = [...dialog.querySelectorAll<HTMLButtonElement>(`[aria-label^="${t("Format")}"]`)];
    expect(formatBtns).toHaveLength(2);
    await act(async () => formatBtns[1]!.click());
    spy.mockClear();
    await act(async () => dialog.querySelector<HTMLButtonElement>(".ps-pub-foot .ps-primary-cta")!.click());
    const openMsg = spy.mock.calls.find(([data]) => data?.type === "ZUPOST_OPEN_STUDIO")?.[0];
    expect(
      openMsg?.draft?.targetEditions?.map((te: { account: string; draftId: string; lang: string }) => [te.account, te.draftId, te.lang]),
    ).toEqual([
      ["x-en", "work-en", "en"],
      ["x-zh", "work-zh", "zh-Hans"],
    ]);
    expect(publishedDrafts).toHaveLength(0);
  } finally {
    delete document.documentElement.dataset.zupostExtension;
    delete document.documentElement.dataset.zupostEditions;
    act(() => root.unmount());
    spy.mockRestore();
  }
});

test("URL preserves opened work & language across refresh (including guest) and shelf routes restore directly", async () => {
  for (const shelfSub of ["calendar", "replies", "history"] as const) {
    const mounted = await mountPostPage(EMPTY_SNAP, { sub: shelfSub });
    try {
      expect(mounted.box.querySelector(`.ps-home-nav [data-section="${shelfSub}"][aria-current="page"]`)).not.toBeNull();
    } finally {
      act(() => mounted.root.unmount());
    }
  }

  const bilingualMat: MaterialItem = {
    id: "arc:bi",
    ref: "did:zu:ada~bi",
    source: "archive",
    kind: "text",
    workKind: "recap",
    title: "Fallback Title",
    excerpt: "",
    tags: [],
    at: NOW,
    article: {
      workKey: "bi",
      kind: "recap",
      pages: 1,
      articles: [
        { lang: "en", cid: "cid-en", size: 10 },
        { lang: "zh-Hans", cid: "cid-zh", size: 10 },
      ],
    },
  };
  const enJaMat: MaterialItem = {
    ...bilingualMat,
    id: "arc:enja",
    ref: "did:zu:ada~enja",
    title: "EN/JA Recap",
    article: {
      workKey: "enja",
      kind: "recap",
      pages: 1,
      articles: [
        { lang: "ja", cid: "cid-ja", size: 10 },
        { lang: "en", cid: "cid-en2", size: 10 },
      ],
    },
  };
  const createFromDeck = vi.fn(async () => "guest-draft-zh");
  const guestBox = document.createElement("div");
  document.body.append(guestBox);
  const guestRoot = createRoot(guestBox);
  try {
    await act(async () =>
      guestRoot.render(
        <PostPage
          {...standardKit({
            go: () => {},
            toast: () => {},
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: false, roles: [] }),
            useFile: () => undefined,
          })}
          usePanelInfo={hookOf({
            activePanelId: "post",
            app: "post",
            rest: "",
            missing: null,
            path: "/post",
            search: `?work=${encodeURIComponent(bilingualMat.ref)}&lang=zh-Hans`,
            hash: "",
            from: undefined,
            move: 0,
            moved: false,
            y: 0,
          })}
          sub=""
          useStudio={hookOf(cell({ ...EMPTY_SNAP, me: null, drafts: [], archiveMaterials: [bilingualMat] }))}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (d: string) => d }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "d"}
          createDraftFromDeck={createFromDeck}
          saveDraft={async () => {}}
          duplicateDraft={async () => "c"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "c", mime: "image/jpeg" })}
          saveCroppedMedia={async () => ({ cid: "c", mime: "image/jpeg" })}
          publishNow={async () => ({ sentCount: 0, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 0, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={domain("pol-services")}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "r"}
          createEventDraft={async () => "e"}
          backTo={(fb) => fb}
          t={appWords("post")}
        />,
      ),
    );
    await vi.waitFor(() =>
      expect(createFromDeck).toHaveBeenCalledWith(expect.objectContaining({ itemId: "arc:bi", preferredLang: "zh-Hans", exactLang: true })),
    );
    expect(guestBox.querySelector(".ps-writing-head")).not.toBeNull();
  } finally {
    act(() => guestRoot.unmount());
  }

  expect(pickMaterialEditionLang(bilingualMat.article!.articles, "zh-Hans")).toBe("zh-Hans");
  expect(pickMaterialEditionLang(enJaMat.article!.articles, "zh-Hans")).toBe("en");
});

test("Article editor keeps formatting toolbar visible and moves Details & Materials to bottom-right dock", async () => {
  const t = appWords("post");
  const coverDraft: PostDraft = {
    ...RECAP_DRAFT,
    id: "recap-cover-en",
    blocks: [
      { id: "cov-1", kind: "image", cover: true, media: { cid: "bafy-cov", mime: "image/jpeg", origin: "archive" } },
      { id: "b1", kind: "paragraph", text: "Body text." },
    ],
  };
  const mounted = await mountPostPage({ ...EMPTY_SNAP, drafts: [RECAP_DRAFT, coverDraft] }, { persistDrafts: true });
  try {
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${RECAP_DRAFT.id}"]`)!.click());
    expect(mounted.box.querySelector(".ps-substack-bar")).not.toBeNull();
    expect(mounted.box.querySelector(".ps-substack-bar .ps-mode-group")).toBeNull();
    expect(mounted.box.querySelector(".ps-writing-tools")).toBeNull();
    expect(mounted.box.querySelector(".ps-draft-credit-bar")).toBeNull();

    const dock = mounted.box.querySelector<HTMLElement>(".ps-ed-corner-dock")!;
    expect(dock).not.toBeNull();
    const materialsBtn = dock.querySelector<HTMLButtonElement>(`[aria-label="${t("Materials")}"]`)!;
    const settingsBtn = dock.querySelector<HTMLButtonElement>(`[aria-label="${t("Settings")}"]`)!;
    expect(materialsBtn).not.toBeNull();
    expect(settingsBtn).not.toBeNull();

    await act(async () => materialsBtn.click());
    expect(materialsBtn.getAttribute("aria-pressed")).toBe("true");
    expect(mounted.box.querySelector(".ps-substack-desk.has-tray > .ps-inline-tray")).not.toBeNull();
    expect(mounted.box.querySelector(".ps-substack-fmt")?.lastElementChild?.classList.contains("ps-ed-sep")).toBe(false);
    const prose = mounted.box.querySelector<HTMLElement>(".ps-substack-prose .tiptap")!;
    await act(async () => {
      prose.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      prose.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      prose.focus();
    });
    expect(mounted.box.querySelector(".ps-inline-tray")).not.toBeNull();
    await act(async () => materialsBtn.click());
    expect(mounted.box.querySelector(".ps-inline-tray")).toBeNull();
    expect(materialsBtn.getAttribute("aria-pressed")).toBe("false");

    await act(async () => settingsBtn.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector(".ps-ed-settings-sheet")).not.toBeNull();
    expect(dialog.querySelector(".ps-draft-credit-bar")).not.toBeNull();
    expect(dialog.textContent).not.toContain(t("Pin"));
    expect(dialog.textContent).not.toContain(t("Duplicate"));
    expect(dialog.textContent).not.toContain(t("Copy Link"));
    expect(dialog.querySelector(".ps-ed-cover-frame")).not.toBeNull();
    expect(dialog.textContent).toContain(t("Select Image"));
    expect(dialog.textContent).toContain(`${RECAP_DRAFT.title!.length} / 60`);
    expect(dialog.textContent).toContain(`${RECAP_DRAFT.lead!.length} / 160`);

    const titleInput = dialog.querySelector<HTMLInputElement>("#ps-settings-title")!;
    const descInput = dialog.querySelector<HTMLTextAreaElement>("#ps-settings-desc")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(titleInput, "Updated Card Title");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
      const areaSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      areaSetter.call(descInput, "Short social preview.");
      descInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(() => {
      expect(dialog.textContent).toContain("18 / 60");
      expect(dialog.textContent).toContain("21 / 160");
    });
  } finally {
    act(() => mounted.root.unmount());
  }

  const withCover = await mountPostPage({ ...EMPTY_SNAP, drafts: [coverDraft] }, { persistDrafts: true });
  try {
    await act(async () => withCover.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${coverDraft.id}"]`)!.click());
    await act(async () => withCover.box.querySelector<HTMLButtonElement>(`.ps-ed-corner-dock [aria-label="${t("Settings")}"]`)!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector(".ps-ed-cover-frame.has-cover img")?.getAttribute("src")).toBe("blob:bafy-cov");
    expect(dialog.textContent).toContain(t("Replace"));
    expect(dialog.textContent).toContain(t("Crop"));
    expect(dialog.textContent).toContain(t("Remove"));
    const removeBtn = [...dialog.querySelectorAll<HTMLButtonElement>(".ps-ed-cover-actions button")].find((b) =>
      b.textContent?.includes(t("Remove")),
    )!;
    await act(async () => removeBtn.click());
    await vi.waitFor(() => {
      expect(dialog.querySelector(".ps-ed-cover-frame.has-cover")).toBeNull();
      expect(dialog.textContent).toContain(t("Select Image"));
    });
  } finally {
    act(() => withCover.root.unmount());
  }
});

test("standalone sibling short editions group into one shelf row and failed add-language cleans up and toasts", async () => {
  const shortEn: PostDraft = {
    ...BASE_DRAFT,
    id: "short-en",
    editionSource: "short-en",
    lang: "en",
    from: ["short-en"],
    title: "Standalone EN",
  };
  const shortZh: PostDraft = {
    ...shortEn,
    id: "short-zh",
    lang: "zh-Hans",
    title: "独立中文版",
  };
  const grouped = shelfEntries([shortEn, shortZh], [], undefined, "en");
  expect(grouped).toHaveLength(1);
  expect(grouped[0]?.languages).toEqual(["en", "zh-Hans"]);

  const toasts: string[] = [];
  const deleted: string[] = [];
  const t = appWords("post");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () =>
      root.render(
        <PostPage
          {...standardKit({
            go: () => {},
            toast: (msg) => toasts.push(msg),
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
            useFile: () => undefined,
          })}
          usePanelInfo={hookOf({
            activePanelId: "post",
            app: "post",
            rest: "",
            missing: null,
            path: "/post",
            search: "",
            hash: "",
            from: undefined,
            move: 0,
            moved: false,
            y: 0,
          })}
          sub=""
          useStudio={hookOf(cell({ ...EMPTY_SNAP, drafts: [shortEn] }))}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (d: string) => d }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "orphan-ja"}
          saveDraft={async () => {
            throw new Error("Save rejected");
          }}
          duplicateDraft={async () => "c"}
          deleteDraft={async (id) => {
            deleted.push(id);
          }}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "c", mime: "image/jpeg" })}
          saveCroppedMedia={async () => ({ cid: "c", mime: "image/jpeg" })}
          publishNow={async () => ({ sentCount: 0, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 0, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={domain("pol-services")}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "r"}
          createEventDraft={async () => "e"}
          backTo={(fb) => fb}
          t={t}
        />,
      ),
    );
    await act(async () => box.querySelector<HTMLButtonElement>(`[data-entry="draft:${shortEn.id}"]`)!.click());
    expect(box.querySelector(".ps-composer-head .ps-mode-group")).toBeNull();
    const addLangBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar button")].find((b) =>
      b.textContent?.includes(t("Add Language")),
    )!;
    await act(async () => addLangBtn.click());
    const jaBtn = [...document.querySelectorAll<HTMLButtonElement>(".ps-edition-add-menu button")].find((b) => b.textContent === "日本語")!;
    await act(async () => jaBtn.click());
    expect(deleted).toEqual(["orphan-ja"]);
    expect(toasts).toContain("Save rejected");
  } finally {
    act(() => root.unmount());
  }
});

test("Materials separates Replays from standalone Recaps and importing a Chinese Recap stays in the Article Editor", async () => {
  const t = appWords("post");
  const legacyReplay: MaterialItem = {
    ...DECK_ITEM,
    id: "arc:deck:replay-1",
    ref: "did:zu:ada~replay1",
    title: "Governance Replay Deck",
    workKind: "recap",
    deck: {
      key: "replay-1",
      pages: 3,
      files: [{ cid: "bafy-rep-pdf", name: "slides.pdf", type: "application/pdf", size: 100 }],
      articles: [{ lang: "en", cid: "cid-legacy-art", size: 50 }],
    },
  };
  const standaloneRecap: MaterialItem = {
    id: "arc:recap:zh-1",
    ref: "did:zu:ada~recap-zh",
    source: "archive",
    kind: "text",
    workKind: "recap",
    title: "中文回顾稿",
    excerpt: "回顾摘要",
    tags: [],
    at: NOW,
    article: {
      workKey: "recap-zh",
      kind: "recap",
      pages: 1,
      articles: [{ lang: "zh-Hans", cid: "cid-zh-recap", size: 80 }],
    },
  };
  const importedDraft: PostDraft = {
    ...RECAP_DRAFT,
    id: "draft-imported-zh",
    lang: "zh-Hans",
    editionSource: standaloneRecap.ref,
    from: [standaloneRecap.ref],
    title: "中文回顾稿正文标题",
    lead: "中文导语内容",
    blocks: [{ id: "b-zh", kind: "paragraph", text: "这里是中文正文。" }],
  };
  const studioCell = cell<PostSnapshot>({
    ...EMPTY_SNAP,
    drafts: [RECAP_DRAFT],
    archiveMaterials: [legacyReplay, standaloneRecap],
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () =>
      root.render(
        <PostPage
          {...standardKit({
            go: () => {},
            toast: () => {},
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
            useFile: () => undefined,
          })}
          usePanelInfo={hookOf({
            activePanelId: "post",
            app: "post",
            rest: "",
            missing: null,
            path: "/post",
            search: "",
            hash: "",
            from: undefined,
            move: 0,
            moved: false,
            y: 0,
          })}
          sub=""
          useStudio={hookOf(studioCell)}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (d: string) => d }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "d"}
          createDraftFromDeck={async () => {
            const cur = studioCell.getSnapshot();
            studioCell.set({ ...cur, drafts: [...cur.drafts, importedDraft] });
            return importedDraft.id;
          }}
          saveDraft={async () => {}}
          duplicateDraft={async () => "c"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "c", mime: "image/jpeg" })}
          saveCroppedMedia={async () => ({ cid: "c", mime: "image/jpeg" })}
          publishNow={async () => ({ sentCount: 0, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 0, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={domain("pol-services")}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "r"}
          createEventDraft={async () => "e"}
          backTo={(fb) => fb}
          t={t}
        />,
      ),
    );
    await act(async () => box.querySelector<HTMLButtonElement>(`[data-entry="draft:${RECAP_DRAFT.id}"]`)!.click());
    await act(async () => box.querySelector<HTMLButtonElement>(`.ps-ed-corner-dock [aria-label="${t("Materials")}"]`)!.click());

    const mainTabLabels = [...box.querySelectorAll<HTMLButtonElement>(".ps-inline-tray-nav .ps-cat-pill")].map((b) => b.textContent);
    expect(mainTabLabels).toEqual([t("Photos"), t("Recaps"), t("Audio")]);

    await act(async () => box.querySelector<HTMLButtonElement>(".ps-inline-tray-nav .ps-tray-more")!.click());
    const moreLabels = [...document.querySelectorAll<HTMLButtonElement>(".ps-insert-options button")].map((b) => b.textContent);
    expect(moreLabels).toEqual([t("Replays"), t("Articles"), t("Videos"), t("Text")]);
    expect(moreLabels).not.toContain("Slides");
    const replaysOpt = [...document.querySelectorAll<HTMLButtonElement>(".ps-insert-options button")].find((b) =>
      b.textContent?.includes(t("Replays")),
    )!;
    await act(async () => replaysOpt.click());
    expect(box.querySelector(".ps-inline-tray-body")?.textContent).toContain("Governance Replay Deck");
    expect(box.querySelector(".ps-inline-tray-body")?.textContent).not.toContain(t("Import Recap"));

    await act(async () => box.querySelectorAll<HTMLButtonElement>(".ps-inline-tray-nav .ps-cat-pill")[1]!.click());
    expect(box.querySelector(".ps-inline-tray-body")?.textContent).not.toContain("Governance Replay Deck");
    expect(box.querySelector(".ps-inline-tray-body")?.textContent).toContain("中文回顾稿");
    expect(box.querySelector(".ps-substack-bar-left")).toBeNull();

    const recapCard = [...box.querySelectorAll<HTMLElement>(".ps-inline-tray-body .ps-inline-work")].find((el) =>
      el.textContent?.includes("中文回顾稿"),
    )!;
    await act(async () => recapCard.querySelector<HTMLButtonElement>(".ps-inline-work-title")!.click());
    const loupe = box.querySelector<HTMLElement>(".ps-loupe-mask")!;
    const loupeActionLabels = [...loupe.querySelectorAll<HTMLButtonElement>(".ps-loupe-reader button")].map((b) => b.textContent);
    expect(loupeActionLabels).not.toContain(t("Quote"));
    expect(loupeActionLabels.some((lbl) => lbl?.includes("Clip"))).toBe(false);
    await act(async () => box.querySelector<HTMLButtonElement>(".ps-loupe-foot .ps-primary-cta")!.click());

    await vi.waitFor(() => {
      expect(box.querySelector<HTMLTextAreaElement>(".ps-substack-title")?.value).toBe("中文回顾稿正文标题");
    });
    expect(box.querySelector(".ps-studio-layout")?.getAttribute("data-mpane")).toBe("write");
    expect(box.querySelector(".ps-mob-subnav")).toBeNull();
    expect(box.querySelector(".ps-right-stage.is-article-drawer")).toBeNull();
  } finally {
    act(() => root.unmount());
  }
});

test("switching and adding language editions swaps visible title, lead, and body cleanly without route snapback", async () => {
  const t = appWords("post");
  const enArticle: PostDraft = {
    ...RECAP_DRAFT,
    id: "lang-en",
    lang: "en",
    editionSource: "did:zu:ada~lang-src",
    from: ["did:zu:ada~lang-src"],
    title: "English Title",
    lead: "English Lead",
    blocks: [{ id: "b-en", kind: "paragraph", text: "English Body" }],
  };
  const sourceMat: MaterialItem = {
    id: "arc:lang-src",
    ref: "did:zu:ada~lang-src",
    source: "archive",
    kind: "text",
    workKind: "recap",
    title: "English Title",
    excerpt: "",
    tags: [],
    at: NOW,
    article: {
      workKey: "lang-src",
      kind: "recap",
      pages: 1,
      articles: [{ lang: "en", cid: "cid-en-only", size: 10 }],
    },
  };
  const studioCell = cell<PostSnapshot>({ ...EMPTY_SNAP, drafts: [enArticle], archiveMaterials: [sourceMat] });
  let curSearch = "";
  let curMove = 0;
  const panelCell = cell({
    activePanelId: "post",
    app: "post",
    rest: "",
    missing: null,
    path: "/post",
    search: curSearch,
    hash: "",
    from: undefined,
    move: curMove,
    moved: false,
    y: 0,
  });
  const createFromDeck = vi.fn(async () => "should-not-materialize");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () =>
      root.render(
        <PostPage
          {...standardKit({
            go: (to: string) => {
              const qIdx = to.indexOf("?");
              curSearch = qIdx >= 0 ? to.slice(qIdx) : "";
              curMove += 1;
              panelCell.set({ ...panelCell.getSnapshot(), search: curSearch, move: curMove });
            },
            toast: () => {},
            useApps: hookOf([{ id: "p", name: "post", title: "Post", publisher: "pol", enabled: true }]),
            useCity: hookOf({ did: "did:zu:city", name: "zuchiangmai.com", loaded: true, resident: true, roles: [] }),
            useFile: () => undefined,
          })}
          usePanelInfo={hookOf(panelCell)}
          sub=""
          useStudio={hookOf(studioCell)}
          useArticlePreviews={hookOf(new Map())}
          useNames={hookOf(cell({ of: (d: string) => d }))}
          useSignIn={hookOf(cell(null))}
          clearSignIn={() => {}}
          createDraft={async () => "lang-zh"}
          createDraftFromDeck={createFromDeck}
          saveDraft={async (d) => {
            const cur = studioCell.getSnapshot();
            const exists = cur.drafts.some((x) => x.id === d.id);
            studioCell.set({
              ...cur,
              drafts: exists ? cur.drafts.map((x) => (x.id === d.id ? d : x)) : [...cur.drafts, d],
            });
          }}
          duplicateDraft={async () => "c"}
          deleteDraft={async () => {}}
          togglePinDraft={async () => {}}
          setSlotTimes={async () => {}}
          attachFile={async () => ({ cid: "c", mime: "image/jpeg" })}
          saveCroppedMedia={async () => ({ cid: "c", mime: "image/jpeg" })}
          publishNow={async () => ({ sentCount: 0, errors: [], results: [] })}
          scheduleAt={async () => ({ sentCount: 0, errors: [] })}
          unscheduleDraft={async () => {}}
          takeDownNote={async () => {}}
          refreshConnections={async () => {}}
          startPlatformAuth={async () => ({ kind: "oauth" })}
          connectPlatform={async () => {}}
          disconnectPlatform={async () => {}}
          setAccountGrant={async () => {}}
          revokeAccountGrant={async () => {}}
          openExternal={() => {}}
          tSocial={domain("pol-services")}
          refreshReplies={async () => {}}
          sendReply={async () => {}}
          markRepliesSeen={async () => {}}
          polishSegment={async (text) => text}
          copyLink={async () => true}
          loadTapeQuotes={async () => []}
          updateMaterialPrefs={async () => {}}
          createDraftFromRefs={async () => "r"}
          createEventDraft={async () => "e"}
          backTo={(fb) => fb}
          t={t}
        />,
      ),
    );
    await act(async () => box.querySelector<HTMLButtonElement>(`[data-entry="draft:${enArticle.id}"]`)!.click());
    expect(box.querySelector<HTMLTextAreaElement>(".ps-substack-title")?.value).toBe("English Title");
    expect(box.querySelector(".ps-substack-prose")?.textContent).toContain("English Body");

    const addLangBtn = [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar button")].find((b) =>
      b.textContent?.includes(t("Add Language")),
    )!;
    await act(async () => addLangBtn.click());
    const zhBtn = [...document.querySelectorAll<HTMLButtonElement>(".ps-edition-add-menu button")].find(
      (b) => b.textContent === "简体中文",
    )!;
    await act(async () => zhBtn.click());

    await vi.waitFor(() => {
      expect(box.querySelector<HTMLTextAreaElement>(".ps-substack-title")?.value).toBe("");
    });
    expect(box.querySelector<HTMLTextAreaElement>("textarea.ps-substack-subtitle:not(.ps-subheading)")?.value).toBe("");
    expect(box.querySelector(".ps-substack-prose")?.textContent ?? "").not.toContain("English Body");
    expect(createFromDeck).not.toHaveBeenCalled();

    const titleEl = box.querySelector<HTMLTextAreaElement>(".ps-substack-title")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(titleEl, "中文标题");
      titleEl.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(() => {
      expect(studioCell.getSnapshot().drafts.find((d) => d.id === "lang-zh")?.title).toBe("中文标题");
    });

    const tabLabels = () => [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar [role='tab']")].map((b) => b.textContent);
    const getTab = (label: string) =>
      [...box.querySelectorAll<HTMLButtonElement>(".ps-edition-bar [role='tab']")].find((b) => b.textContent === label)!;
    expect(tabLabels()).toEqual(["English", "简体中文"]);
    await act(async () => getTab("English").click());
    await vi.waitFor(() => {
      expect(box.querySelector<HTMLTextAreaElement>(".ps-substack-title")?.value).toBe("English Title");
    });
    expect(tabLabels()).toEqual(["English", "简体中文"]);
    expect(box.querySelector(".ps-substack-prose")?.textContent).toContain("English Body");

    await act(async () => getTab("简体中文").click());
    await vi.waitFor(() => {
      expect(box.querySelector<HTMLTextAreaElement>(".ps-substack-title")?.value).toBe("中文标题");
    });
    expect(tabLabels()).toEqual(["English", "简体中文"]);
    expect(box.querySelector(".ps-substack-prose")?.textContent ?? "").not.toContain("English Body");
  } finally {
    act(() => root.unmount());
  }
});

test("PublishSheet enables API Now for Article and Recap, filters to X Article accounts, supports Save to X Drafts and per-account language editions, and links Chrome Web Store", async () => {
  const t = appWords("post");
  const enArticle: PostDraft = {
    ...BASE_DRAFT,
    id: "art-en",
    workKind: "article",
    format: "article",
    lang: "en",
    editionSource: "did:zu:ada~art1",
    from: ["did:zu:ada~art1"],
    title: "English Essay",
    lead: "English lead",
    blocks: [{ id: "b1", kind: "paragraph", text: "English body" }],
    segments: [],
  };
  const zhArticle: PostDraft = {
    ...enArticle,
    id: "art-zh",
    lang: "zh-Hans",
    title: "中文文章",
    lead: "中文导语",
    blocks: [{ id: "b2", kind: "paragraph", text: "中文正文" }],
  };
  const published: PostDraft[] = [];
  const saved: PostDraft[] = [];
  const xDraftCalls: { id: string; account?: string }[] = [];

  const withXAndBsky: PostSnapshot = {
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "x",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "oauth",
        queued: 0,
        accounts: [
          { platform: "x", id: "x-en", handle: "zcm_en", name: "ZCM EN", owner: "me", broken: false },
          { platform: "x", id: "x-zh", handle: "zcm_zh", name: "ZCM ZH", owner: "me", broken: false },
        ],
      },
      {
        platform: "bsky",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "password",
        queued: 0,
        accounts: [{ platform: "bsky", id: "bsky-1", handle: "zcm.bsky.social", name: "ZCM Bsky", owner: "me", broken: false }],
      },
    ],
    drafts: [enArticle, zhArticle, RECAP_DRAFT],
  };

  const mounted = await mountPostPage(withXAndBsky, {
    persistDrafts: true,
    onSave: (d) => saved.push(d),
    onPublish: (d) => published.push(d),
    onPushXDraft: async (id, target) => {
      xDraftCalls.push({ id, ...(target ? { account: target.account } : {}) });
      const handle = target?.account === "x-zh" ? "zcm_zh" : "zcm_en";
      return { id: `d-${id}`, url: `https://x.com/compose/articles/edit/d-${id}`, handle };
    },
  });
  try {
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${enArticle.id}"]`)!.click());
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const modeBtns = [...dialog.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")];
    expect(modeBtns[1]?.disabled).toBe(false);
    expect(modeBtns[2]?.disabled).toBe(false);
    expect(modeBtns[2]?.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelectorAll("button.ps-pub-link")).toHaveLength(1);

    await act(async () => modeBtns[0]!.click());
    const installLink = dialog.querySelector<HTMLAnchorElement>('a[href*="chromewebstore.google.com"]');
    expect(installLink?.href).toBe("https://chromewebstore.google.com/detail/zupost/mjbnpdpglidodmhpfkealfefkohbkobc");

    await act(async () => modeBtns[2]!.click());

    expect(dialog.textContent).toContain("X Article");
    expect(dialog.textContent).toContain("@zcm_en");
    expect(dialog.textContent).toContain("@zcm_zh");
    expect(dialog.textContent).not.toContain("@zcm.bsky.social");
    expect(dialog.textContent).not.toContain(t("Short posts only"));
    expect(dialog.querySelector(".ps-pub-banner.is-warn")?.textContent).toContain("@zcm_en");
    expect(dialog.querySelector(".ps-pub-banner.is-warn")?.textContent).toContain("@zcm_zh");

    const selects = [...dialog.querySelectorAll<HTMLSelectElement>(".ps-pub-select")];
    expect(selects).toHaveLength(2);
    await act(async () => {
      selects[0]!.value = "art-en";
      selects[0]!.dispatchEvent(new Event("change", { bubbles: true }));
      selects[1]!.value = "art-zh";
      selects[1]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const submit = dialog.querySelector<HTMLButtonElement>(".ps-pub-foot .ps-primary-cta")!;
    expect(submit.textContent).toBe(t("Publish {n} articles", { n: 2 }));
    await act(async () => submit.click());
    expect(saved.map((d) => [d.id, d.targets.map((tg) => tg.account)])).toEqual([
      ["art-en", ["x-en"]],
      ["art-zh", ["x-zh"]],
    ]);
    expect(published.map((d) => [d.id, d.targets.map((tg) => tg.account)])).toEqual([
      ["art-en", ["x-en"]],
      ["art-zh", ["x-zh"]],
    ]);

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog2 = document.querySelector('[role="dialog"]')!;
    await act(async () => dialog2.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")[2]!.click());
    const xZhRowCheck = dialog2.querySelector<HTMLInputElement>('[data-option-id$=":x-zh"] input[type="checkbox"]')!;
    if (!xZhRowCheck.checked) {
      await act(async () => xZhRowCheck.click());
    }
    const selects2 = [...dialog2.querySelectorAll<HTMLSelectElement>(".ps-pub-select")];
    expect(selects2).toHaveLength(2);
    await act(async () => {
      selects2[0]!.value = "art-en";
      selects2[0]!.dispatchEvent(new Event("change", { bubbles: true }));
      selects2[1]!.value = "art-zh";
      selects2[1]!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const draftToggle = dialog2.querySelector<HTMLInputElement>(".ps-pub-toggle input")!;
    await act(async () => draftToggle.click());
    expect(dialog2.querySelector(".ps-pub-banner.is-warn")).toBeNull();
    const saveSubmit = dialog2.querySelector<HTMLButtonElement>(".ps-pub-foot .ps-primary-cta")!;
    expect(saveSubmit.textContent).toBe(t("Save {n} to X Drafts", { n: 2 }));
    await act(async () => saveSubmit.click());
    expect(xDraftCalls).toEqual([
      { id: "art-en", account: "x-en" },
      { id: "art-zh", account: "x-zh" },
    ]);
    expect(mounted.box.querySelector(".ps-sent")?.textContent).toContain("@zcm_en");
    expect(mounted.box.querySelector(".ps-sent")?.textContent).toContain("@zcm_zh");
  } finally {
    act(() => mounted.root.unmount());
  }

  const noX = await mountPostPage({
    ...EMPTY_SNAP,
    platforms: [
      {
        platform: "bsky",
        available: true,
        known: true,
        connected: true,
        broken: false,
        authKind: "password",
        queued: 0,
        accounts: [{ platform: "bsky", id: "bsky-1", handle: "zcm.bsky.social", name: "ZCM Bsky", owner: "me", broken: false }],
      },
    ],
    drafts: [RECAP_DRAFT],
  });
  try {
    await act(async () => noX.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${RECAP_DRAFT.id}"]`)!.click());
    await act(async () => noX.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const modeBtns = [...dialog.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")];
    expect(modeBtns[2]?.disabled).toBe(false);
    expect(modeBtns[2]?.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.querySelectorAll("button.ps-pub-link")).toHaveLength(1);
    expect(dialog.textContent).toContain(t("Connect an X account to publish articles via API."));
    expect(dialog.textContent).not.toContain(t("Short posts only"));
    const manageBtn = [...dialog.querySelectorAll<HTMLButtonElement>(".ps-pub-empty .ps-pub-link")].find(
      (b) => b.textContent === t("Manage Accounts"),
    )!;
    await act(async () => manageBtn.click());
    expect(noX.box.querySelector(".ps-accounts-page")).not.toBeNull();
  } finally {
    act(() => noX.root.unmount());
  }
});

test("article figure disables native image drag, exposes drag handles, selects on click, moves across paragraphs, and replaces image in place", async () => {
  const t = appWords("post");
  const photoTwo: MaterialItem = {
    ...PHOTO_ITEM,
    id: "mat-photo-2",
    ref: "did:zu:ada~photo2",
    title: "Evening Panel",
    cid: "bafy-photo-2",
  };
  const articleDraft: PostDraft = {
    ...RECAP_DRAFT,
    id: "art-figure-ux",
    title: "Figure Editing Draft",
    lead: "Lead",
    blocks: [
      { id: "p-top", kind: "paragraph", text: "First paragraph." },
      {
        id: "fig-main",
        kind: "image",
        media: { cid: "bafy-photo-1", mime: "image/jpeg", origin: "archive", alt: "Hall A Crowd" },
        caption: "Original caption",
        width: "wide",
      },
      { id: "p-bottom", kind: "paragraph", text: "Second paragraph." },
    ],
  };
  const saved: PostDraft[] = [];
  const mounted = await mountPostPage(
    { ...EMPTY_SNAP, drafts: [articleDraft], archiveMaterials: [PHOTO_ITEM, photoTwo] },
    {
      persistDrafts: true,
      onSave: (d) => saved.push(d),
    },
  );
  try {
    const entryBtn = mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${articleDraft.id}"]`);
    expect(entryBtn).not.toBeNull();
    await act(async () => entryBtn?.click());

    await vi.waitFor(() => {
      expect(mounted.box.querySelector(".ps-sub-figure img")).not.toBeNull();
    });

    const img = mounted.box.querySelector<HTMLImageElement>(".ps-sub-figure img");
    expect(img?.getAttribute("draggable")).toBe("false");

    const frame = mounted.box.querySelector<HTMLElement>(".ps-sub-figure .ps-sub-frame");
    expect(frame?.hasAttribute("data-drag-handle")).toBe(true);

    await act(async () => frame?.click());

    await vi.waitFor(() => {
      expect(mounted.box.querySelector(".ps-sub-figure.selected")).not.toBeNull();
    });

    const bar = mounted.box.querySelector<HTMLElement>(".ps-sub-fig-bar");
    expect(bar).not.toBeNull();
    expect(bar?.querySelector(".ps-sub-fig-drag[data-drag-handle]")).not.toBeNull();

    const findBarBtn = (label: string): HTMLButtonElement => {
      const btn = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-sub-fig-bar button")].find(
        (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
      );
      if (!btn) throw new Error(`expected figure toolbar button "${label}"`);
      return btn;
    };

    const moveUpBtn = findBarBtn(t("Move up"));
    const moveDownBtn = findBarBtn(t("Move down"));
    expect(moveUpBtn.disabled).toBe(false);
    expect(moveDownBtn.disabled).toBe(false);
    findBarBtn(t("Replace"));
    findBarBtn(t("Column"));
    findBarBtn(t("Wide"));
    findBarBtn(t("Crop"));
    findBarBtn(t("Copy"));
    findBarBtn(t("Remove"));

    await act(async () => moveUpBtn.click());
    await vi.waitFor(() => {
      const last = saved.at(-1);
      expect(last?.blocks?.map((b) => b.kind)).toEqual(["image", "paragraph", "paragraph"]);
    });
    expect(findBarBtn(t("Move up")).disabled).toBe(true);
    expect(findBarBtn(t("Move down")).disabled).toBe(false);

    await act(async () => findBarBtn(t("Move down")).click());
    await vi.waitFor(() => {
      const last = saved.at(-1);
      expect(last?.blocks?.map((b) => b.kind)).toEqual(["paragraph", "image", "paragraph"]);
    });

    await act(async () => findBarBtn(t("Move down")).click());
    await vi.waitFor(() => {
      const last = saved.at(-1);
      expect(last?.blocks?.map((b) => b.kind)).toEqual(["paragraph", "paragraph", "image"]);
    });
    expect(findBarBtn(t("Move up")).disabled).toBe(false);
    expect(findBarBtn(t("Move down")).disabled).toBe(true);

    await act(async () => findBarBtn(t("Replace")).click());
    await vi.waitFor(() => {
      expect(mounted.box.querySelector(".ps-inline-pair-lbl")?.textContent).toBe(t("Choose a photo to replace this image"));
    });

    const photoCard = [...mounted.box.querySelectorAll<HTMLButtonElement>(".ps-inline-photo")].find((btn) =>
      btn.textContent?.includes("Evening Panel"),
    );
    expect(photoCard).toBeDefined();
    await act(async () => photoCard?.click());

    await vi.waitFor(() => {
      const last = saved.at(-1);
      const images = last?.blocks?.filter((b) => b.kind === "image") ?? [];
      expect(images).toHaveLength(1);
      expect(images[0]?.media?.cid).toBe("bafy-photo-2");
      expect(images[0]?.id).toBe("fig-main");
      expect(images[0]?.caption).toBe("Original caption");
      expect(images[0]?.width).toBe("wide");
    });
    expect(mounted.box.querySelectorAll(".ps-sub-figure")).toHaveLength(1);
    expect(mounted.box.querySelector(".ps-inline-tray")).toBeNull();
  } finally {
    act(() => mounted.root.unmount());
  }
});

test("Short Post editor uses centered serene layout with Preview, Materials, and Settings corner dock", async () => {
  const t = appWords("post");
  const { event: _ev, ...baseWithoutEvent } = BASE_DRAFT;
  const shortDraft: PostDraft = {
    ...baseWithoutEvent,
    id: "short-clean-ux",
    format: "short",
    segments: [{ id: "seg-1", text: "Hello from Zuzalu", media: [] }],
  };
  const saved: PostDraft[] = [];
  const mounted = await mountPostPage(
    {
      ...EMPTY_SNAP,
      channels: [{ id: "did:zu:host~ev-clean", kind: "event", title: "Morning Sync", at: NOW }],
      drafts: [shortDraft],
      archiveMaterials: [PHOTO_ITEM],
    },
    {
      persistDrafts: true,
      onSave: (d) => saved.push(d),
    },
  );
  try {
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${shortDraft.id}"]`)!.click());

    expect(mounted.box.querySelector(".ps-left-shelf")).toBeNull();
    expect(mounted.box.querySelector(".ps-mob-subnav")).toBeNull();
    expect(mounted.box.querySelector(".ps-right-stage")).toBeNull();
    expect(mounted.box.querySelector(".ps-dest-pill")).toBeNull();
    expect(mounted.box.textContent).not.toContain(t("Pin"));
    expect(mounted.box.textContent).not.toContain(t("Duplicate"));
    expect(mounted.box.textContent).not.toContain(t("Copy Link"));
    expect(mounted.box.textContent).not.toContain(t("Connect Account"));

    const dock = mounted.box.querySelector<HTMLElement>(".ps-ed-corner-dock");
    expect(dock).not.toBeNull();
    const previewBtn = dock!.querySelector<HTMLButtonElement>(`button[aria-label="${t("Preview")}"]`)!;
    const materialsBtn = dock!.querySelector<HTMLButtonElement>(`button[aria-label="${t("Materials")}"]`)!;
    const settingsBtn = dock!.querySelector<HTMLButtonElement>(`button[aria-label="${t("Settings")}"]`)!;
    expect(previewBtn).not.toBeNull();
    expect(materialsBtn).not.toBeNull();
    expect(settingsBtn).not.toBeNull();

    await act(async () => materialsBtn.click());
    expect(mounted.box.querySelector(".ps-substack-desk.has-tray")).not.toBeNull();
    expect(mounted.box.querySelector(".ps-inline-tray")).not.toBeNull();
    expect(materialsBtn.getAttribute("aria-pressed")).toBe("true");

    const textarea = mounted.box.querySelector<HTMLTextAreaElement>(".ps-node-textarea")!;
    await act(async () => {
      textarea.focus();
      textarea.click();
    });
    expect(mounted.box.querySelector(".ps-inline-tray")).not.toBeNull();

    const photoCard = mounted.box.querySelector<HTMLButtonElement>(".ps-inline-photo")!;
    await act(async () => photoCard.click());
    await vi.waitFor(() => {
      expect(saved.at(-1)?.segments[0]?.media.some((m) => m.cid === PHOTO_ITEM.cid)).toBe(true);
    });
    expect(mounted.box.querySelector(".ps-inline-tray")).not.toBeNull();

    await act(async () => previewBtn.click());
    expect(previewBtn.getAttribute("aria-pressed")).toBe("true");
    expect(materialsBtn.getAttribute("aria-pressed")).toBe("false");
    const previewTray = mounted.box.querySelector<HTMLElement>(".ps-short-preview-tray")!;
    expect(previewTray).not.toBeNull();
    const tabLabels = [...previewTray.querySelectorAll<HTMLButtonElement>(".ps-comp-tab")].map((b) => b.textContent);
    expect(tabLabels).toEqual(["X", "Instagram", "Bluesky", "Threads", "Farcaster", "Facebook"]);

    await act(async () => settingsBtn.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.querySelector(".ps-link-event")).not.toBeNull();
    expect(dialog.textContent).toContain(t("Add Tag"));
    expect(dialog.querySelector(".ps-draft-credit-bar")).not.toBeNull();
  } finally {
    act(() => mounted.root.unmount());
  }
});

test("Short Post media tiles use frameless overlay controls, support moving and dragging across posts, and place Media upload in each segment footer", async () => {
  const t = appWords("post");
  const { event: _ev, ...baseWithoutEvent } = BASE_DRAFT;
  const imgA = { cid: "bafy-short-a", mime: "image/jpeg", alt: "Photo A", origin: "local" as const };
  const imgB = { cid: "bafy-short-b", mime: "image/jpeg", alt: "Photo B", origin: "local" as const };
  const threadDraft: PostDraft = {
    ...baseWithoutEvent,
    id: "short-media-ux",
    format: "short",
    segments: [
      { id: "seg-1", text: "First post", media: [] },
      { id: "seg-2", text: "Second post", media: [imgA, imgB] },
    ],
  };
  const saved: PostDraft[] = [];
  const mounted = await mountPostPage(
    {
      ...EMPTY_SNAP,
      drafts: [threadDraft],
    },
    {
      persistDrafts: true,
      onSave: (d) => saved.push(d),
    },
  );
  try {
    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${threadDraft.id}"]`)?.click());

    expect(mounted.box.querySelector(".ps-seg-thumb-bar")).toBeNull();
    expect(mounted.box.querySelector(".ps-att-bar")).toBeNull();
    expect(mounted.box.querySelector(".ps-composer-head")).toBeNull();

    const rows = [...mounted.box.querySelectorAll<HTMLElement>(".ps-seg-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector<HTMLButtonElement>(`.ps-seg-foot button[aria-label="${t("Media")}"]`)).not.toBeNull();
    expect(rows[1]?.querySelector<HTMLButtonElement>(`.ps-seg-foot button[aria-label="${t("Media")}"]`)).not.toBeNull();

    const post2Thumbs = [...(rows[1]?.querySelectorAll<HTMLElement>(".ps-seg-thumb") ?? [])];
    expect(post2Thumbs).toHaveLength(2);
    expect(post2Thumbs[0]?.getAttribute("draggable")).toBe("true");
    expect(post2Thumbs[0]?.querySelector("img")?.getAttribute("draggable")).toBe("false");

    const moveUpBtn = post2Thumbs[0]?.querySelector<HTMLButtonElement>(`button[aria-label="${t("Move to previous post")}"]`);
    expect(moveUpBtn).not.toBeNull();
    await act(async () => moveUpBtn?.click());

    await vi.waitFor(() => {
      const latest = saved.at(-1);
      expect(latest?.segments[0]?.media.map((m) => m.cid)).toEqual(["bafy-short-a"]);
      expect(latest?.segments[1]?.media.map((m) => m.cid)).toEqual(["bafy-short-b"]);
    });

    const rowsAfterMove = [...mounted.box.querySelectorAll<HTMLElement>(".ps-seg-row")];
    const post1Thumb = rowsAfterMove[0]?.querySelector<HTMLElement>(".ps-seg-thumb");
    expect(post1Thumb).not.toBeNull();

    await act(async () => {
      post1Thumb?.dispatchEvent(new Event("dragstart", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      rowsAfterMove[1]?.dispatchEvent(new Event("dragover", { bubbles: true, cancelable: true }));
    });
    expect(rowsAfterMove[1]?.classList.contains("is-media-drop")).toBe(true);
    await act(async () => {
      rowsAfterMove[1]?.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    });

    await vi.waitFor(() => {
      const latest = saved.at(-1);
      expect(latest?.segments[0]?.media.map((m) => m.cid)).toEqual([]);
      expect(latest?.segments[1]?.media.map((m) => m.cid)).toEqual(["bafy-short-b", "bafy-short-a"]);
    });

    const rowsAfterDrop = [...mounted.box.querySelectorAll<HTMLElement>(".ps-seg-row")];
    const firstThumbPost2 = rowsAfterDrop[1]?.querySelector<HTMLElement>(".ps-seg-thumb");
    const cropBtn = firstThumbPost2?.querySelector<HTMLButtonElement>(`button[aria-label="${t("Crop")}"]`);
    expect(cropBtn).not.toBeNull();
    await act(async () => cropBtn?.click());
    expect(document.body.querySelector(".ps-crop-stage")).not.toBeNull();
    await act(async () => document.body.querySelector<HTMLButtonElement>(".ui-sheet-close")?.click());

    const removeBtn = firstThumbPost2?.querySelector<HTMLButtonElement>(`button[aria-label="${t("Remove")}"]`);
    expect(removeBtn).not.toBeNull();
    await act(async () => removeBtn?.click());
    await vi.waitFor(() => {
      const latest = saved.at(-1);
      expect(latest?.segments[1]?.media.map((m) => m.cid)).toEqual(["bafy-short-a"]);
    });
  } finally {
    act(() => mounted.root.unmount());
  }
});

test("SourceLoupe prunes pseudo-workflow bloat across Recap, Video, Audio, and Note, and PublishSheet defaults to API Now with single Manage Accounts CTA", async () => {
  const t = appWords("post");
  const { SourceLoupe } = await import("../src/client/loupe.tsx");

  const recapItem: MaterialItem = {
    id: "arc:recap:clean",
    ref: "did:zu:ada~recap-clean",
    source: "archive",
    kind: "text",
    workKind: "recap",
    title: "Clean Recap Preview",
    excerpt: "Recap summary",
    tags: [],
    at: NOW,
    article: {
      workKey: "recap-clean",
      kind: "recap",
      pages: 1,
      articles: [
        { lang: "en", cid: "cid-en", size: 80 },
        { lang: "zh-Hans", cid: "cid-zh", size: 80 },
      ],
    },
  };
  const videoItem: MaterialItem = {
    id: "arc:vid:clean",
    ref: "did:zu:ada~vid-clean",
    source: "archive",
    kind: "video",
    workKind: "video",
    title: "Stage Demo Clip",
    excerpt: "Short clip caption text",
    cid: "bafy-vid",
    mime: "video/mp4",
    durationMs: 25_000,
    tags: [],
    at: NOW,
  };
  const audioItem: MaterialItem = {
    id: "arc:aud:clean",
    ref: "did:zu:ada~aud-clean",
    source: "archive",
    kind: "audio",
    workKind: "audio",
    title: "Panel Recording",
    excerpt: "Audio transcript",
    tapeDurationMs: 120_000,
    inlineQuotes: [{ timeMs: 12_000, timeLabel: "00:12", speaker: "Ada", text: "Local first wins.", marked: true }],
    tags: [],
    at: NOW,
  };
  const longNoteItem: MaterialItem = {
    id: "priv:note:clean",
    ref: "did:zu:ada~note-clean",
    source: "private",
    kind: "text",
    workKind: "text",
    title: "Long Private Note",
    excerpt: "First paragraph",
    fullText: `${"Long private field note paragraph with plenty of words to exceed the old thread split threshold. ".repeat(3)}\n\nSecond paragraph.`,
    tags: [],
    at: NOW,
  };

  const baseLoupeProps = {
    allMaterials: [recapItem, videoItem, audioItem, longNoteItem],
    allPhotos: [],
    quotes: [],
    t,
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    onClose: () => {},
    onSelectItem: () => {},
    onLoadQuotes: async () => [],
    onLoadDeckChapters: async () => [
      { index: 0, slide: 1, heading: "Opening", paragraphs: ["Clean chapter body."], timeMs: 0, timeLabel: "00:00" },
    ],
    onSaveMedia: async () => ({ cid: "bafy-saved", mime: "image/jpeg" }),
    onInsertText: () => {},
    onInsertQuote: () => {},
    onInsertMedia: () => {},
    onConvertPublication: () => {},
    onConvertDeck: async () => {},
    onOpenCrop: () => {},
  };

  const loupeBox = document.createElement("div");
  document.body.append(loupeBox);
  const loupeRoot = createRoot(loupeBox);
  try {
    await act(async () => loupeRoot.render(<SourceLoupe {...baseLoupeProps} item={recapItem} />));
    await vi.waitFor(() => expect(loupeBox.textContent).toContain("Clean chapter body."));
    const recapButtons = [...loupeBox.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.textContent);
    expect(recapButtons).not.toContain(t("Quote"));
    expect(recapButtons.some((lbl) => lbl?.includes("Clip"))).toBe(false);
    expect(recapButtons).not.toContain(t("To Thread"));
    expect(recapButtons).toContain(t("Import Recap"));
    expect(loupeBox.textContent).toContain("English");
    expect(loupeBox.textContent).toContain("中文");

    await act(async () => loupeRoot.render(<SourceLoupe {...baseLoupeProps} item={videoItem} />));
    expect(loupeBox.textContent).not.toContain("9:16");
    expect(loupeBox.textContent).not.toContain("Subtitles");
    expect(loupeBox.textContent).not.toContain("Clip Caption");
    expect(loupeBox.querySelector("video")).not.toBeNull();
    expect(loupeBox.querySelector(".ps-loupe-foot .ps-primary-cta")?.textContent).toBe(t("Insert Video"));

    await act(async () => loupeRoot.render(<SourceLoupe {...baseLoupeProps} item={audioItem} />));
    expect(loupeBox.querySelector('input[type="search"]')).not.toBeNull();
    const audioButtons = [...loupeBox.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.textContent);
    expect(audioButtons).toContain(t("Highlights"));
    expect(audioButtons).toContain(t("Quote"));
    expect(audioButtons).not.toContain("Quote Card");
    expect(audioButtons.some((lbl) => lbl?.includes("Clip"))).toBe(false);

    await act(async () => loupeRoot.render(<SourceLoupe {...baseLoupeProps} item={longNoteItem} />));
    const noteButtons = [...loupeBox.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.textContent);
    expect(noteButtons).not.toContain(t("To Thread"));
    expect(noteButtons.some((lbl) => lbl?.includes("Clip"))).toBe(false);
    expect(loupeBox.querySelector(".ps-loupe-foot .ps-primary-cta")?.textContent).toBe(t("Insert All"));
  } finally {
    act(() => loupeRoot.unmount());
  }

  const emptyShort = await mountPostPage({ ...EMPTY_SNAP, drafts: [BASE_DRAFT] });
  try {
    await act(async () => emptyShort.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${BASE_DRAFT.id}"]`)!.click());
    await act(async () => emptyShort.box.querySelector<HTMLButtonElement>(".ps-writing-head .ps-primary-cta")!.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const modeBtns = [...dialog.querySelectorAll<HTMLButtonElement>(".ps-pub-mode")];
    expect(modeBtns[2]?.disabled).toBe(false);
    expect(modeBtns[2]?.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.textContent).toContain(t("Direct API"));
    expect(dialog.textContent).toContain(
      t("Connect an API account (X, Bluesky, Threads, Instagram, Facebook, or Farcaster) to publish directly without ZuPost."),
    );
    expect(dialog.querySelectorAll("button.ps-pub-link")).toHaveLength(1);
    expect(dialog.querySelector('a[href*="chromewebstore.google.com"]')).toBeNull();

    await act(async () => modeBtns[0]!.click());
    const storeLink = dialog.querySelector<HTMLAnchorElement>('a[href*="chromewebstore.google.com"]');
    expect(storeLink?.href).toBe("https://chromewebstore.google.com/detail/zupost/mjbnpdpglidodmhpfkealfefkohbkobc");
    expect(dialog.querySelectorAll("button.ps-pub-link")).toHaveLength(1);
  } finally {
    act(() => emptyShort.root.unmount());
  }
});

test("drafts can be deleted with two-step confirmation from both ContentHome and Editor Settings", async () => {
  const t = appWords("post");
  const deleted: string[] = [];
  const secondDraft: PostDraft = {
    ...BASE_DRAFT,
    id: "draft-2",
    title: "Second Short Draft",
    segments: [{ id: "seg-2", text: "Another draft body", media: [] }],
  };
  const mounted = await mountPostPage(
    { ...EMPTY_SNAP, drafts: [BASE_DRAFT, secondDraft] },
    { persistDrafts: true, onDeleteDraft: (id) => deleted.push(id) },
  );
  try {
    const firstTile = mounted.box.querySelector<HTMLElement>(`[data-draft-tile="${BASE_DRAFT.id}"]`)!;
    expect(firstTile).not.toBeNull();
    const deleteIcon = firstTile.querySelector<HTMLButtonElement>(`button[aria-label="${t("Delete")}"]`)!;
    expect(deleteIcon).not.toBeNull();

    await act(async () => deleteIcon.click());
    expect(deleted).toEqual([]);
    expect(mounted.box.querySelector(".ps-writing-head")).toBeNull();
    expect(firstTile.textContent).toContain(t("Cancel"));
    expect(firstTile.textContent).toContain(t("Confirm Delete"));

    await act(async () => firstTile.querySelector<HTMLButtonElement>(".ps-row-del-cancel")!.click());
    expect(firstTile.querySelector(".ps-row-del-confirm")).toBeNull();
    expect(deleted).toEqual([]);

    await act(async () => firstTile.querySelector<HTMLButtonElement>(`button[aria-label="${t("Delete")}"]`)!.click());
    await act(async () => firstTile.querySelector<HTMLButtonElement>(".ps-row-del-confirm")!.click());
    expect(deleted).toEqual([BASE_DRAFT.id]);
    expect(mounted.box.querySelector(`[data-draft-tile="${BASE_DRAFT.id}"]`)).toBeNull();

    await act(async () => mounted.box.querySelector<HTMLButtonElement>(`[data-entry="draft:${secondDraft.id}"]`)!.click());
    expect(mounted.box.querySelector(".ps-writing-head")).not.toBeNull();

    const settingsBtn = mounted.box.querySelector<HTMLButtonElement>(`.ps-ed-dock-btn[aria-label="${t("Settings")}"]`)!;
    await act(async () => settingsBtn.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const deleteDraftBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes(t("Delete Draft")),
    );
    expect(deleteDraftBtn).not.toBeUndefined();

    await act(async () => deleteDraftBtn!.click());
    expect(deleted).toEqual([BASE_DRAFT.id]);
    const confirmBtn = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === t("Confirm Delete"));
    expect(confirmBtn).not.toBeUndefined();

    await act(async () => confirmBtn!.click());
    expect(deleted).toEqual([BASE_DRAFT.id, secondDraft.id]);
    expect(mounted.box.querySelector(".ps-writing-head")).toBeNull();
    expect(mounted.box.querySelector(".ps-home")).not.toBeNull();
  } finally {
    act(() => mounted.root.unmount());
  }
});
