// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

const me = "did:zu:reviewer";
const city = "did:zu:city";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function snapshot(status: string, room = true) {
  const task = {
    id: "one",
    owner: me,
    title: "Compare slides",
    roomId: room ? "talk" : "",
    summary: "Conflicting sources",
    status,
    stage: "Check",
    agentId: "slides",
    href: "",
    charges: [],
    revision: 2,
    updatedAt: 1,
  };
  return {
    board: {
      city,
      me,
      coordinators: [me],
      primary: room ? "pol" : "",
      consent: true,
      agents: [],
      tasks: [task, { ...task, id: "two", roomId: "", owner: "other", status: "waiting_review" }],
      editorial: [],
      rooms: room
        ? [
            {
              id: "talk",
              owner: me,
              taskId: "one",
              bot: "pol",
              state: status === "consulting" ? "open" : "waiting_review",
              messages: [{ author: "agent", role: "agent", text: "Which version?", at: 1 }],
            },
          ]
        : [],
    },
  };
}

async function setup(read: () => Promise<ValueMap>) {
  await applyLanguages(["en"]);
  const device = start(demos, { me, city, roles: ["coordinator"], services: { workflow: read } });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
  });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  frame.open("demos");
  const { box } = frame;
  await vi.waitFor(() => expect(box.querySelector(".dm-capsule-input")).toBeTruthy());
  return { device, box, badge: () => box.querySelector<HTMLButtonElement>(".dm-mast .dm-work-notice") };
}

test("a human review reaches the closed workspace without exposing messages or alerting for Bot traffic", async () => {
  let data = snapshot("consulting");
  const read = vi.fn(async () => data);
  const { box, badge } = await setup(read);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  expect(badge()).toBeNull();
  data = snapshot("waiting_review");
  window.dispatchEvent(new Event("focus"));
  await vi.waitFor(() => expect(badge()?.textContent).toBe("1"));
  expect(box.textContent).not.toContain("Which version?");
  expect(box.textContent).not.toContain("Compare slides");
  expect(document.querySelector(".dm-work")).toBeNull();
  badge()?.click();
  await vi.waitFor(() => expect(document.querySelector(".dm-work")?.textContent).toContain("Which version?"));
  expect(badge()).toBeNull();
});

test("a review with no primary assistant opens the work list, including the assigned task", async () => {
  const { badge } = await setup(async () => snapshot("waiting_review", false));
  await vi.waitFor(() => expect(badge()?.textContent).toBe("1"));
  badge()?.click();
  await vi.waitFor(() => expect(document.querySelector(".dm-work .dm-work-feed")?.textContent).toContain("Compare slides"));
});

test("only actionable editorial assignments count, and a disconnected workflow clears the badge quietly", async () => {
  const { board } = snapshot("needs_attention", false);
  const event = { event: "one", title: "Talk", owner: me, href: "", replay: "ready", assignment: "review", canOpen: true, updatedAt: 4 };
  const read = vi.fn(
    async (): Promise<ValueMap> => ({
      board: {
        ...board,
        editorial: [
          event,
          { ...event, event: "two", owner: "other" },
          { ...event, event: "three", canOpen: false },
          { ...event, event: "four", assignment: "writing" },
        ],
      },
    }),
  );
  const { badge, box } = await setup(read);
  await vi.waitFor(() => expect(badge()?.textContent).toBe("2"));
  read.mockRejectedValue(new Error("unavailable"));
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(badge()).toBeNull());
  expect(box.textContent).not.toContain("Couldn’t open city work");
  expect(document.querySelector(".dm-work")).toBeNull();
});

test("late responses from another account or another city cannot request attention", async () => {
  const pending = deferred<ValueMap>();
  const read = vi.fn(async (): Promise<ValueMap> => pending.promise);
  const { device, badge, box } = await setup(read);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  device.as("did:zu:other", []);
  await device.settle();
  await vi.waitFor(() => expect(box.textContent).toContain("Only coordinators can use Assistant."));
  pending.resolve(snapshot("waiting_review"));
  await device.settle();
  expect(badge()).toBeNull();
  device.as(me, ["coordinator"]);
  const stale = snapshot("waiting_review");
  stale.board.city = "did:zu:another";
  read.mockResolvedValue(stale);
  await device.settle();
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(badge()).toBeNull();
});

test("a foreground chat sees new and resolved reviews without polling in the background or stacking slow reads", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const visible = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  onTestFinished(() => {
    visible.mockRestore();
  });
  const read = vi.fn(async () => snapshot("consulting"));
  const { badge } = await setup(read);
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  visible.mockReturnValue(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledTimes(1);
  visible.mockReturnValue(false);
  const slow = deferred<ReturnType<typeof snapshot>>();
  read.mockReturnValueOnce(slow.promise);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(read).toHaveBeenCalledTimes(2);
  slow.resolve(snapshot("waiting_review"));
  await vi.waitFor(() => expect(badge()?.textContent).toBe("1"));
  read.mockResolvedValue(snapshot("completed", false));
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.waitFor(() => expect(badge()).toBeNull());
});
