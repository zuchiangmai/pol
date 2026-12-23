// @vitest-environment happy-dom

import { draftSchedule } from "@pol/app-kit";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { type ToggleDrafts, useEventDrafts } from "../src/client/event-drafts.tsx";
import type { DemosFace, DemosTranslator } from "../src/client/shared.ts";
import type { DemosBot, DemosRoutineItem, DemosSnapshot } from "../src/model.ts";

const translate: DemosTranslator = (key, params) =>
  params ? key.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`)) : key;

const activeBot: DemosBot = {
  id: "pol",
  name: "Pol",
  icon: "tholos",
  scope: "self",
  role: "general",
  prompt: "",
  plugins: ["archive", "post"],
  updatedAt: 1,
};

function makeSnapshot(routines: readonly DemosRoutineItem[] = []): DemosSnapshot {
  return {
    ready: true,
    mode: "agent",
    connection: "ready",
    busy: false,
    webEnabled: false,
    me: "did:zu:writer",
    city: "did:zu:city",
    cityClosed: false,
    canManageCity: true,
    scope: "self",
    activeBot,
    bots: [activeBot],
    deletedBots: [],
    managedBotIds: [],
    botStatuses: {},
    memories: [],
    routines,
    plugins: [],
    disabledPlugins: [],
    pinnedBots: [],
    hiddenBots: [],
    unreadBots: [],
    botOrder: ["pol"],
    libraryTasks: [],
    starredItems: [],
    tasks: [],
    receipts: [],
  };
}

function Harness({
  routines,
  save,
  preview,
  toast,
  onReady,
}: {
  readonly routines: readonly DemosRoutineItem[];
  readonly save: DemosFace["saveRoutine"];
  readonly preview: DemosFace["runRoutine"];
  readonly toast: (msg: string, err?: boolean) => void;
  readonly onReady: (toggle: ToggleDrafts) => void;
}) {
  const { toggle, dialog } = useEventDrafts(makeSnapshot(routines), false, save, preview, toast, translate);
  onReady(toggle);
  return <div>{dialog}</div>;
}

afterEach(() => {
  document.body.replaceChildren();
});

test("draftSchedule parses legacy subtitle schedules while EventDrafts sheet omits Subtitles checkbox and saves '-' track slot", async () => {
  expect(draftSchedule("draft-event:0:zh-Hans:en,th:3")).toEqual({
    delay: 0,
    language: "zh-Hans",
    subtitleLanguages: ["en", "th"],
    limit: 3,
  });

  const legacyRule: DemosRoutineItem = {
    id: "rule-1",
    bot: "pol",
    owner: "did:zu:writer",
    role: "general",
    name: "Event Drafts",
    prompt: "Fermentation",
    enabled: false,
    triggerKind: "schedule",
    schedule: "draft-event:0:zh-Hans:en,th:3",
    plugins: ["archive", "post"],
    createdAt: 1,
    updatedAt: 1,
  };

  let toggleRef: ToggleDrafts | undefined;
  const savedInputs: Parameters<DemosFace["saveRoutine"]>[0][] = [];
  const save: DemosFace["saveRoutine"] = vi.fn(async (input) => {
    savedInputs.push(input);
    return {
      ok: true as const,
      data: {
        routine: {
          ...legacyRule,
          ...input,
          id: input.id ?? "rule-1",
          bot: input.bot ?? "pol",
          enabled: input.enabled ?? false,
          role: "general" as const,
          owner: "did:zu:writer",
          triggerKind: "schedule" as const,
          createdAt: 1,
          updatedAt: 2,
        },
      },
    };
  });
  const preview: DemosFace["runRoutine"] = vi.fn(async () => ({
    ok: true as const,
    data: { state: "done", skipped: true, reason: "waiting" },
  }));
  const toast = vi.fn();

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    flushSync(() =>
      root.render(
        <Harness
          routines={[legacyRule]}
          save={save}
          preview={preview}
          toast={toast}
          onReady={(toggle) => {
            toggleRef = toggle;
          }}
        />,
      ),
    );
    await toggleRef?.(true);
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('input[type="checkbox"]')).toBeNull();
    expect(dialog?.textContent).not.toContain("Subtitles");

    const previewBtn = [...(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent === "Preview");
    expect(previewBtn).toBeDefined();
    previewBtn?.click();

    await vi.waitFor(() => expect(savedInputs).toHaveLength(1));
    expect(savedInputs[0]).toMatchObject({
      id: "rule-1",
      bot: "pol",
      enabled: false,
      prompt: "Fermentation",
      schedule: "draft-event:0:zh-Hans:-:3",
    });
  } finally {
    root.unmount();
  }
});
