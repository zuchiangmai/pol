// @vitest-environment happy-dom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { HomeContext } from "../src/client/event-home.tsx";
import { EventMessage, type MaterialAction } from "../src/client/event-message.tsx";
import { defaults, type EventNotice, type EventRow, inboxFor } from "../src/client/event-rules.ts";
import type { DemosTranslator, EventMaterials } from "../src/client/shared.ts";
import { demosUiStore, draftFor, outgoingDraft } from "../src/client/store.ts";

const t: DemosTranslator = ((key: string) => key) as DemosTranslator;

test("EventMessage offers separate Generate Recap and Create Replay actions and store clears eventRef after sending", () => {
  const { getSnapshot, actions } = demosUiStore().create();
  actions.selectEvent("content", "did:zu:host~ev1", "Initial question");
  const sent = outgoingDraft(getSnapshot(), "content");
  actions.selectEvent("content", "did:zu:host~ev1", "Updated question");
  actions.markSent("content", sent);
  expect(draftFor(getSnapshot(), "content").eventRef).toBe("");

  const ev: EventRow = {
    ref: "did:zu:host~ev1",
    title: "Longevity Talk",
    place: "Main Hall",
    start: 1_000_000,
    end: 2_000_000,
    ended: true,
    relation: "host",
    href: "/events/ev1",
    archive: "/archive/e/ev1",
  };
  const notice: EventNotice = {
    key: "n1",
    ref: ev.ref,
    at: 2_500_000,
    state: "new",
  };

  const renderWith = (materials: EventMaterials) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const sentActions: MaterialAction[] = [];
    const context: HomeContext = {
      archive: true,
      calendar: { ready: true, at: 2_500_000, events: [ev] },
      materials,
      renderSlot: () => null,
      reminders: {
        inbox: inboxFor("owner"),
        prefs: defaults,
        opened: false,
        saving: false,
        open: () => {},
        close: () => {},
        save: async () => {},
        respond: () => {},
      },
    };
    flushSync(() => {
      root.render(
        <EventMessage
          context={context}
          event={ev}
          notice={notice}
          go={vi.fn()}
          useFile={() => undefined}
          t={t}
          send={(action) => sentActions.push(action)}
          link={vi.fn()}
          disabled={false}
        />,
      );
    });
    const genToggle = host.querySelector<HTMLButtonElement>(".dm-event-generate");
    flushSync(() => genToggle?.click());
    return {
      host,
      sentActions,
      cleanup: () => {
        root.unmount();
        host.remove();
      },
    };
  };

  const unpaired = renderWith(new Map([[ev.ref, { sources: "pair", canUpload: true, canPairReplay: true }]]));
  try {
    const createBtn = unpaired.host.querySelector<HTMLButtonElement>(".dm-event-create");
    const replayBtn = unpaired.host.querySelector<HTMLButtonElement>(".dm-event-replay");
    expect(createBtn?.textContent).toContain("Generate Recap");
    expect(replayBtn?.textContent).toContain("Create Replay");
    flushSync(() => createBtn?.click());
    flushSync(() => replayBtn?.click());
    expect(unpaired.sentActions).toEqual(["create", "replay"]);
  } finally {
    unpaired.cleanup();
  }

  const alreadyHasReplay = renderWith(new Map([[ev.ref, { sources: "pair", canUpload: true, hasReplay: true }]]));
  try {
    expect(alreadyHasReplay.host.querySelector(".dm-event-create")).toBeTruthy();
    expect(alreadyHasReplay.host.querySelector(".dm-event-replay")).toBeNull();
  } finally {
    alreadyHasReplay.cleanup();
  }

  const recapWithoutReplay = renderWith(new Map([[ev.ref, { sources: "article", canUpload: true, canPairReplay: true }]]));
  try {
    expect(recapWithoutReplay.host.querySelector(".dm-event-brief")?.textContent).toContain("Generate Introduction");
    expect(recapWithoutReplay.host.querySelector(".dm-event-replay")?.textContent).toContain("Create Replay");
  } finally {
    recapWithoutReplay.cleanup();
  }
});
