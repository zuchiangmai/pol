// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { expect, onTestFinished, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { adaptAgentView } from "./test-entries.ts";

async function setup() {
  await applyLanguages(["en"]);
  const invoke = vi.fn(async () => ({ ok: true as const, data: {} }));
  const requests: string[] = [];
  const turns: { selectedApps?: unknown; collaborators?: unknown; plugins?: unknown; botGrants?: unknown }[] = [];
  const apps = ["spaces", "events", "identity", "vault", "library"];
  const device = start(demos, {
    me: "did:zu:reader",
    city: "did:zu:city",
    roles: ["coordinator"],
    commandBus: {
      async listApps() {
        return apps.map((app) => ({
          app,
          title: app[0]?.toUpperCase() + app.slice(1),
          summary: app,
          commands: { list: { doc: "List", effect: "read" as const, args: { type: "map" as const, fields: {} } } },
        }));
      },
      async describeApp(app: string) {
        return (await this.listApps()).find((item) => item.app === app);
      },
      invoke,
    },
    services: {
      agent: adaptAgentView(async (call, input) => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") return { bots: [] };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "im-list") return { channels: [] };
        if (call === "start" || call === "say") {
          requests.push(call);
          turns.push({
            selectedApps: input.selectedApps,
            collaborators: input.collaborators,
            plugins: input.plugins,
            botGrants: input.botGrants,
          });
          return { job: "chat", state: "done", bot: "reader", owner: "did:zu:reader", role: "general" };
        }
        if (call === "get") {
          return {
            job: "chat",
            bot: "reader",
            owner: "did:zu:reader",
            role: "general",
            state: "done",
            ask: "List workshops",
            steps: 1,
            tokens: 10,
            plan: [],
            checkpoints: [],
            deliverables: [],
            events: [
              { seq: 1, kind: "user", at: 1, data: JSON.stringify({ text: "List workshops" }) },
              { seq: 2, kind: "assistant", at: 2, data: JSON.stringify({ text: "Listed" }) },
            ],
          };
        }
        return {};
      }),
    },
  });
  const root = new Context();
  onTestFinished(async () => {
    await root.fiber.dispose();
    device.dispose();
    document.body.replaceChildren();
  });
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const state = () => model.sources.state.getSnapshot();
  expect((await model.commands.saveBot.run({ id: "reader", name: "Reader", plugins: ["events"] })).ok).toBe(true);
  expect((await model.commands.configure.run({ bot: "reader", disabledPlugins: ["spaces", "library"] })).ok).toBe(true);
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  await root.use(guarded({ apply: (ctx: Context) => void ctx.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  frame.open("demos");
  const { box } = frame;
  const find = <T extends HTMLElement>(selector: string) => {
    const item = box.querySelector<T>(selector);
    if (!item) throw new Error(selector);
    return item;
  };
  const input = await vi.waitFor(() => find<HTMLTextAreaElement>("textarea.dm-capsule-input"));
  const type = (text: string) => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const send = () => find<HTMLButtonElement>("button.dm-send-btn");
  const card = () => find('[data-control="mention-connect"]');
  const option = (app: string) => find<HTMLButtonElement>(`[data-mention="app:${app}"]`);
  type("@");
  await vi.waitFor(() => expect(option("spaces")).toBeDefined());
  return { model, box, state, input, type, send, card, option, requests, invoke, turns, apps };
}

test("the app picker reflects real grants, and connecting the Bot and device each needs a separate click", async () => {
  const { box, state, input, type, send, card, option, requests, invoke } = await setup();
  expect(option("events").textContent).toContain("Connected");
  expect(option("spaces").textContent).toContain("Connect");
  expect(box.querySelector('[data-mention="app:identity"],[data-mention="app:vault"],[data-mention="app:archive"]')).toBeNull();
  option("spaces").click();
  await vi.waitFor(() => expect(input.value).toBe("@Spaces "));
  type("@Spaces Find a room");
  await vi.waitFor(() => expect(card().textContent).toContain("Reader"));
  expect(send().disabled).toBe(true);
  expect(state().activeBot.plugins).toEqual(["events"]);
  const grant = card().querySelector("button");
  grant?.click();
  grant?.click();
  await vi.waitFor(() => expect(card().textContent).toContain("Bots on This Device"));
  expect(state().activeBot.plugins).toEqual(["events", "spaces"]);
  expect(state().disabledPlugins).toEqual(["spaces", "library"]);
  expect(send().disabled).toBe(true);
  card().querySelector("button")?.click();
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  expect(state().disabledPlugins).toEqual(["library"]);
  expect(input.value).toBe("@Spaces Find a room");
  expect(box.querySelector('[data-control="mention-connect"]')).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  expect(requests).toEqual([]);
});

test("a live revocation blocks a selected app, and deleting the chip changes no permissions", async () => {
  const { box, model, state, input, type, send, card, option, requests } = await setup();
  option("events").click();
  await vi.waitFor(() => expect(input.value).toBe("@Events "));
  type("@Events Plan a workshop");
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  await model.commands.configure.run({ disabledPlugins: ["events", "spaces", "library"] });
  await vi.waitFor(() => expect(card().textContent).toContain("Bots on This Device"));
  expect(send().disabled).toBe(true);
  type("Plan a workshop");
  await vi.waitFor(() => expect(box.querySelector('[data-control="mention-connect"]')).toBeNull());
  expect(state().disabledPlugins).toEqual(["events", "spaces", "library"]);
  expect(requests).toEqual([]);
});

test("selected app IDs stay with the primary Bot on start and say and are checked against the current catalog", async () => {
  const { model, box, input, type, send, option, turns, apps, requests } = await setup();
  option("events").click();
  await vi.waitFor(() => expect(input.value).toBe("@Events "));
  type("@Events @Demos");
  const pol = await vi.waitFor(() => {
    const node = box.querySelector<HTMLButtonElement>('[data-mention="bot:demos"]');
    if (!node) throw new Error("Missing Demos");
    return node;
  });
  pol.click();
  await vi.waitFor(() => expect(input.value).toBe("@Events @Demos "));
  type("@Events @Demos List workshops");
  await vi.waitFor(() => expect(send().disabled).toBe(false));
  send().click();
  await vi.waitFor(() => expect(requests).toEqual(["start"]));
  expect(turns[0]).toMatchObject({ plugins: ["events"], selectedApps: ["events"] });
  expect(JSON.parse(String(turns[0]?.collaborators))).toEqual([{ id: "demos", name: "Demos", instructions: expect.any(String) }]);
  await vi.waitFor(() => expect(model.sources.state.getSnapshot().busy).toBe(false));
  const steer = (selectedApps: string[]) => model.commands.steer.run({ job: "chat", text: "Review the list", selectedApps });
  expect((await steer(["events"])).ok).toBe(true);
  expect(turns[1]).toMatchObject({ selectedApps: ["events"], botGrants: { bot: "reader", plugins: ["events"] } });
  expect((await steer(["spaces"])).ok).toBe(false);
  expect((await steer(["events", "events"])).ok).toBe(false);
  expect((await model.commands.dispatch.run({ ask: "List", bot: "reader", selectedApps: ["vault"] })).ok).toBe(false);
  apps.splice(apps.indexOf("events"), 1);
  expect((await steer(["events"])).ok).toBe(false);
  expect(requests).toEqual(["start", "say"]);
});
