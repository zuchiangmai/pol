// @vitest-environment happy-dom

import { cell, type ServiceDirectorySnapshot } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bindCommands } from "@pol/ui/helpers";
import { act, useMemo, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Board, type BoardProps } from "../src/client/page.tsx";
import { type BoardAgentOps, boardCommands, type CityMemory, type CityPass, type CitySkill } from "../src/commands.ts";
import * as app from "../src/index.ts";
import type { boardModel } from "../src/model.ts";
import { board, city, me, task } from "./data.ts";

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

function createMockAgentOps(initial?: { skills?: CitySkill[]; memories?: CityMemory[]; passes?: CityPass[] }) {
  let skills: CitySkill[] = initial?.skills ?? [
    {
      slug: "recording-materials",
      revision: "",
      name: "recording-materials",
      summary: "Prepare event recordings, transcripts, captions, and slide decks.",
      steps: ["Check existing event and Archive sources.", "Pair Slides and Audio into a pure Replay."],
      learned: false,
      canRestore: false,
    },
    {
      slug: "verify-slides",
      revision: "rev-1",
      name: "Verify Slides",
      summary: "Check transcript quotes against slide pages.",
      steps: ["Read transcript", "Match slide page"],
      learned: true,
      canRestore: true,
    },
  ];
  let memories: CityMemory[] = initial?.memories ?? [
    {
      id: "mem-1",
      bot: "replay",
      topic: "Glossary",
      text: "Always cite the exact slide number.",
      updatedAt: 5000,
    },
  ];
  let passes: CityPass[] = initial?.passes ?? [
    {
      bot: "replay",
      key: "city-agent-replay",
      who: "did:key:z6MkReplayAgentKey123456",
      cap: "bafycap1",
      can: ["ai/*", "stt/*"],
      active: true,
      createdAt: 1000,
      updatedAt: 2000,
    },
  ];
  const ops: BoardAgentOps = {
    listSkills: vi.fn(async () => ({ ok: true as const, data: { skills } })),
    changeSkill: vi.fn(async (_bot, payload) => {
      if (payload.action === "delete") {
        skills = skills.filter((s) => s.slug !== payload.slug);
      } else if (payload.action === "restore") {
        skills = skills.map((s) => (s.slug === payload.slug ? { ...s, canRestore: false, learned: false } : s));
      } else {
        const next: CitySkill = {
          slug: payload.slug || "new-skill",
          revision: "rev-2",
          name: payload.name ?? "New Skill",
          summary: payload.summary ?? "Summary",
          steps: [...(payload.steps ?? ["Step 1"])],
          learned: false,
          canRestore: Boolean(payload.slug),
        };
        skills = payload.slug ? skills.map((s) => (s.slug === payload.slug ? next : s)) : [...skills, next];
      }
      return { ok: true as const, data: { skills } };
    }),
    listMemories: vi.fn(async () => ({ ok: true as const, data: { memories } })),
    saveMemory: vi.fn(async (bot, payload) => {
      const saved: CityMemory = {
        id: payload.id ?? `mem-${memories.length + 1}`,
        bot,
        topic: payload.topic ?? "General",
        text: payload.text,
        updatedAt: 9000,
      };
      memories = payload.id ? memories.map((m) => (m.id === payload.id ? saved : m)) : [...memories, saved];
      return { ok: true as const, data: { memory: saved } };
    }),
    deleteMemory: vi.fn(async (_bot, payload) => {
      memories = memories.filter((m) => m.id !== payload.id);
      return { ok: true as const, data: { deleted: true } };
    }),
    listPasses: vi.fn(async (_cityId, bot) => ({
      ok: true as const,
      data: { passes: bot ? passes.filter((p) => p.bot === bot) : passes },
    })),
    grantPass: vi.fn(async (payload) => {
      const next: CityPass = {
        bot: payload.bot,
        key: `city-agent-${payload.bot}`,
        who: "did:key:z6MkGrantedAgentKey987654",
        cap: "bafycap2",
        can: [...payload.can],
        active: true,
        createdAt: 1000,
        updatedAt: 3000,
      };
      passes = [...passes.filter((p) => p.bot !== payload.bot), next];
      return { ok: true as const, data: { pass: next } };
    }),
    revokePass: vi.fn(async (payload) => {
      passes = passes.filter((p) => p.bot !== payload.bot);
      return { ok: true as const, data: { revoked: true } };
    }),
  };
  return ops;
}

async function draw(sub = "", readOnly = false, snapshot = board, agentOps?: BoardAgentOps) {
  const el = document.createElement("div");
  document.body.append(el);
  const go = vi.fn();
  const execute = vi.fn(async () => ({ ok: true as const, data: { board: snapshot } }));
  const commands = bindCommands(boardCommands({ execute, ...(agentOps ? { agent: agentOps } : {}) }), "board");
  const t = ((s: string) => s) as BoardProps["t"];
  root = createRoot(el);
  await act(async () =>
    root?.render(
      <Board commands={commands} t={t} go={go} sub={sub} state={{ scope: `${city}/${me}`, board: snapshot }} readOnly={readOnly} />,
    ),
  );
  async function click(label: string, selector = "button") {
    const button = Array.from(el.querySelectorAll<HTMLElement>(selector)).find(
      (b) => b.textContent?.trim() === label || b.textContent?.startsWith(label),
    );
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => button.click());
  }
  async function clickExact(label: string, selector = "button") {
    const button = Array.from(el.querySelectorAll<HTMLElement>(selector)).find((b) => b.textContent?.trim() === label);
    if (!button) throw new Error(`Missing exact ${label}`);
    await act(async () => button.click());
  }
  return { el, click, clickExact, execute, go };
}

test("four focused tabs navigate cleanly and support URL query tab selection", async () => {
  const { el, click } = await draw();
  const navLabels = Array.from(el.querySelectorAll(".cb-nav button:not(.cb-sync)")).map((b) => b.textContent);
  expect(navLabels).toEqual(["Agents", "Workflows", "Decisions1", "Costs"]);
  expect(el.textContent).not.toContain("Replay agent");
  expect(el.querySelector('a[href*="/demos?citySkills="]')).toBeNull();
  expect(el.textContent).not.toContain("Main assistant");

  await click("Decisions");
  expect(el.textContent).toContain("Main assistant");
  expect(el.querySelector('a[href="/demos"]')).not.toBeNull();

  await click("Workflows");
  expect(el.textContent).toContain("Tasks");
  expect(el.textContent).toContain("Orchestration");
  expect(el.textContent).toContain("Session recording");

  const byQuery = await draw("?tab=costs");
  expect(byQuery.el.textContent).toContain("180 tokens");
});

test("work group opens on the right task and approval requires an explicit second click", async () => {
  const { el, clickExact, execute, go } = await draw("?task=job");
  expect(el.textContent).toContain("I found two versions.");
  await clickExact("Open Chat", "a");
  expect(go).toHaveBeenCalledWith("/demos?room=room");
  await clickExact("Approve", "summary");
  expect(execute).toHaveBeenCalledTimes(1);
  await clickExact("Approve");
  expect(execute).toHaveBeenLastCalledWith({ action: "approve", id: "job", revision: 4, text: "", confirmed: true }, undefined);
});

test("first-class agent profile supports inline updateAgent, read-only built-in SKILL.md cards, skills CRUD, memory CRUD, and city passes", async () => {
  const agentOps = createMockAgentOps();
  const { el, clickExact, execute } = await draw("", false, board, agentOps);

  const replayBtn = Array.from(el.querySelectorAll<HTMLButtonElement>(".cb-roster-item")).find(
    (b) => b.querySelector("strong")?.textContent === "Replay",
  );
  if (!replayBtn) throw new Error("Missing Replay roster button");
  await act(async () => replayBtn.click());

  expect(el.querySelector('a[href*="/demos?citySkills="]')).toBeNull();
  const nameInput = el.querySelector<HTMLInputElement>('input[name="name"]');
  const dutyInput = el.querySelector<HTMLTextAreaElement>('textarea[name="duty"]');
  if (!nameInput || !dutyInput) throw new Error("Missing agent overview edit form");

  const setInput = (node: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    node.dispatchEvent(new Event("change", { bubbles: true }));
  };
  await act(async () => {
    setInput(nameInput, "Replay Producer");
    setInput(dutyInput, "Verify public recordings and slide decks.");
  });
  await clickExact("Save");
  expect(execute).toHaveBeenLastCalledWith(
    {
      action: "updateAgent",
      id: "replay",
      revision: 1,
      name: "Replay Producer",
      duty: "Verify public recordings and slide decks.",
    },
    undefined,
  );

  await clickExact("Skills & Memory");
  expect(agentOps.listSkills).toHaveBeenCalledWith("replay");
  expect(agentOps.listMemories).toHaveBeenCalledWith("replay");
  expect(el.textContent).toContain("recording-materials");
  expect(el.textContent).toContain("Verify Slides");
  expect(el.textContent).toContain("Learned");
  expect(el.textContent).toContain("Always cite the exact slide number.");

  const builtinSkillBtn = Array.from(el.querySelectorAll<HTMLButtonElement>(".cb-item-main")).find((b) =>
    b.textContent?.includes("recording-materials"),
  );
  if (!builtinSkillBtn) throw new Error("Missing built-in skill button");
  await act(async () => builtinSkillBtn.click());
  expect(el.textContent).toContain("Pair Slides and Audio into a pure Replay.");
  expect(el.querySelector(".cb-form-stack input")).toBeNull();
  expect(el.textContent).not.toContain("Remove this skill");
  await clickExact("Back");

  await clickExact("Revert");
  expect(agentOps.changeSkill).toHaveBeenCalledWith("replay", {
    slug: "verify-slides",
    revision: "rev-1",
    action: "restore",
  });
  expect(el.textContent).toContain("Protected");

  await clickExact("Add Note");
  const topicInput = el.querySelector<HTMLInputElement>(".cb-form-stack input");
  const noteInput = el.querySelector<HTMLTextAreaElement>(".cb-form-stack textarea");
  if (!topicInput || !noteInput) throw new Error("Missing memory editor");
  await act(async () => {
    setInput(topicInput, "Policy");
    setInput(noteInput, "Keep links public only.");
  });
  await clickExact("Save");
  expect(agentOps.saveMemory).toHaveBeenCalledWith("replay", {
    topic: "Policy",
    text: "Keep links public only.",
  });
  expect(el.textContent).toContain("Keep links public only.");

  await clickExact("Capabilities & Work");
  expect(agentOps.listPasses).toHaveBeenCalledWith(city, "replay");
  expect(el.textContent).toContain("did:key:z6Mk");
  expect(el.textContent).toContain("stt/*");
  await clickExact("Update Pass", "summary");
  await clickExact("Update Pass");
  expect(agentOps.grantPass).toHaveBeenCalledWith({ bot: "replay", can: ["ai/*", "stt/*"] });
  await clickExact("Revoke Pass", "summary");
  await clickExact("Revoke Pass");
  expect(agentOps.revokePass).toHaveBeenCalledWith({ bot: "replay" });
});

test("Recap and Feed agents are protected from updateAgent, expose Skills & Memory, exclude themselves from Replay rules, and render dedicated overviews", async () => {
  const agentOps = createMockAgentOps();
  const { el, clickExact, execute, go } = await draw("", false, board, agentOps);

  const selectRoster = async (name: string) => {
    const btn = Array.from(el.querySelectorAll<HTMLButtonElement>(".cb-roster-item")).find(
      (b) => b.querySelector("strong")?.textContent === name,
    );
    if (!btn) throw new Error(`Missing ${name}`);
    await act(async () => btn.click());
  };

  await selectRoster("Recap");
  expect(el.querySelector('input[name="name"]')).toBeNull();
  expect(el.textContent).toContain("Skills & Memory");
  await clickExact("Pause");
  expect(execute).toHaveBeenLastCalledWith({ action: "pauseAgent", id: "recap", revision: 1 }, undefined);

  await selectRoster("Feed");
  expect(el.querySelector('input[name="name"]')).toBeNull();
  expect(el.textContent).toContain("Skills & Memory");
  expect(el.textContent).not.toContain("No assigned workflows");
  await clickExact("Open Feed", "a");
  expect(go).toHaveBeenCalledWith("/feed");
  await clickExact("Skills & Memory");
  expect(agentOps.listSkills).toHaveBeenCalledWith("feed");

  await selectRoster("Recap");
  await clickExact("View Events");
  expect(el.textContent).toContain("Neighborhood Assembly");
  expect(Array.from(el.querySelectorAll(".cb-event dt")).map((n) => n.textContent)).toContain("Recap");

  await clickExact("Orchestration");
  expect(Array.from(el.querySelectorAll(".cb-stages li")).map((n) => n.textContent)).toEqual(["1Replay", "2Review", "3Attach Slides"]);
  await clickExact("New Rule");
  const agentLabel = Array.from(el.querySelectorAll("label")).find((l) => l.textContent?.startsWith("Agent"));
  expect(agentLabel?.querySelectorAll('option[value="replay"]')).toHaveLength(1);
  expect(el.textContent).not.toContain("Materials agent");
  expect(el.textContent).not.toContain("Matching agent");
  expect(el.querySelector('option[value="recap"]')).toBeNull();
  expect(el.querySelector('option[value="feed"]')).toBeNull();
  await clickExact("Save Draft");
  expect(execute).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "save",
      rule: expect.objectContaining({ agentId: "replay", reviewerId: "replay" }),
    }),
    undefined,
  );
});

test("a tested edit keeps the live version visible, separate and pausable in Workflows Orchestration", async () => {
  const { el, clickExact, execute } = await draw("?tab=orchestration");
  expect(el.textContent).toContain("Report only · $5");
  await clickExact("Pause");
  expect(execute).toHaveBeenLastCalledWith({ action: "pause", id: "rule", revision: 5 }, undefined);
  await clickExact("Enable", "summary");
  expect(el.textContent).toContain("$10.00");
  expect(execute).toHaveBeenCalledTimes(2);
  await clickExact("Enable");
  expect(execute).toHaveBeenLastCalledWith({ action: "enable", id: "rule", revision: 5, confirmed: true }, undefined);
});

test("each open task counts only for its current agent and editorial progress excludes idle and finished events", async () => {
  const { el } = await draw("", false, {
    ...board,
    tasks: [task, { ...task, id: "past", status: "completed" }],
    editorial: [
      ...board.editorial,
      ...["writing", "queued", "waiting", "published", "paused", "stopped", "failed", "revoked"].map((assignment) => ({
        event: assignment,
        title: assignment,
        owner: me,
        href: "",
        replay: "waiting",
        assignment,
        updatedAt: 100000,
        canOpen: false,
      })),
    ],
  });
  const rosterItem = (name: string) =>
    Array.from(el.querySelectorAll(".cb-roster-item")).find((item) => item.querySelector("strong")?.textContent === name);
  expect(rosterItem("Replay")?.textContent).toContain("1 Open tasks");
  expect(rosterItem("Recap")?.textContent).toContain("5 Events");
  expect(rosterItem("Feed")?.textContent).toContain("1 Published");
  await act(async () => rosterItem("Recap")?.querySelector("strong")?.click());
  expect(el.textContent).toContain("In progress");
  expect(el.textContent).toContain("Waiting for materials");
  expect(el.textContent).not.toContain("Replay agent");
});

test("same-minute events show their own specialist work and never claim an ambiguous replay", async () => {
  const event = board.editorial[0];
  if (!event) throw new Error("Missing event");
  const { el } = await draw("?tab=workflows", false, {
    ...board,
    editorial: ["one", "two", "shared", "shared"].map((key, i) => ({ ...event, event: String(i), href: `/archive/b/${key}` })),
    tasks: [
      { ...task, href: "/archive/b/one" },
      { ...task, id: "past", status: "completed", href: "/archive/b/two" },
      { ...task, id: "other", status: "terminated", href: "/archive/b/shared" },
    ],
  });
  const cards = Array.from(el.querySelectorAll(".cb-event"));
  expect(cards[0]?.querySelector("button")?.textContent).toContain("Replay");
  expect(cards[0]?.textContent).toContain("Review needed");
  expect(cards[1]?.textContent).toContain("Completed");
  for (const card of cards.slice(2)) expect(card.querySelector("button")).toBeNull();
  await act(async () => cards[0]?.querySelector("button")?.click());
  expect(el.textContent).toContain("Check page 4");
});

test("event pipeline shows replay and assignment status per event and only links the host to private work", async () => {
  const { el, clickExact, execute, go } = await draw("?tab=workflows");
  const cards = Array.from(el.querySelectorAll(".cb-event"));
  expect(cards).toHaveLength(4);
  const assembly = cards.find((item) => item.textContent?.includes("Neighborhood Assembly"));
  expect(assembly?.textContent).toContain("Ready");
  expect(assembly?.textContent).toContain("Draft ready for review");
  expect(assembly?.textContent).toContain("You");
  expect(assembly?.querySelector('a[href="/archive/e/assembly"]')).not.toBeNull();
  expect(el.querySelectorAll('a[href^="/demos?eventRef="]')).toHaveLength(1);
  const reading = cards.find((item) => item.textContent?.includes("Reading Group"));
  expect(reading?.textContent).toContain("Check quality");
  expect(reading?.textContent).toContain("Check recording");
  expect(reading?.querySelector("a")).toBeNull();
  expect(el.textContent).toContain("Slides needed");
  expect(el.textContent).toContain("Processing");
  expect(el.textContent).toContain("Unassigned");
  await clickExact("Open Archive", "a");
  expect(go).toHaveBeenLastCalledWith("/archive/e/assembly");
  await clickExact("Open Assistant", "a");
  expect(go).toHaveBeenLastCalledWith("/demos?eventRef=did%3Azu%3Aowner~assembly");
  expect(execute).toHaveBeenCalledTimes(1);
});

test("a closed city shows costs and replay links but no decision or permission controls", async () => {
  const { el, clickExact } = await draw("?task=job", true);
  expect(el.querySelector("textarea")).toBeNull();
  expect(el.querySelector('a[href="/archive/replay"]')).not.toBeNull();
  await clickExact("Costs");
  expect(el.textContent).toContain("180 tokens");
  await clickExact("Agents");
  expect(el.querySelector("fieldset")).toBeNull();
  await clickExact("Workflows");
  expect(el.querySelector('a[href="/archive/e/assembly"]')).not.toBeNull();
  expect(el.querySelector('a[href^="/demos?eventRef="]')).toBeNull();
});

function ConnectedBoard({ model }: { model: ReturnType<typeof boardModel> }) {
  const commands = useMemo(() => bindCommands(model.commands, "board"), [model]);
  const { subscribe, getSnapshot } = model.sources.state;
  const state = useSyncExternalStore(subscribe, getSnapshot);
  const t = ((s: string) => s) as BoardProps["t"];
  return <Board commands={commands} t={t} go={vi.fn()} sub="" state={state} readOnly={false} />;
}

async function waitingBoard(initialDirectory?: ServiceDirectorySnapshot) {
  const directory = cell<ServiceDirectorySnapshot | undefined>(initialDirectory);
  const plugin = {
    ...app,
    apply(ctx: Parameters<typeof app.apply>[0]) {
      (ctx.provide as (name: string, value: unknown) => void)("domain.services", directory);
      app.apply(ctx);
    },
  };
  const device = start(plugin, { me, city, roles: ["coordinator"] });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<ReturnType<typeof boardModel>>("board");
  const el = document.createElement("div");
  document.body.append(el);
  root = createRoot(el);
  await act(async () => root?.render(<ConnectedBoard model={model} />));
  return { el, device, directory };
}

test("a slow workflow connection opens the board on arrival and discards late reads from the previous connection", async () => {
  const { el, device } = await waitingBoard();
  expect(el.textContent).not.toContain("offline");
  expect(el.querySelector('[aria-busy="true"]')?.getAttribute("aria-label")).toBe("Connecting…");
  expect(el.textContent).toContain("Workflows");
  expect(el.textContent).not.toContain("Try Again");
  let fail = () => {};
  const slow = vi.fn(
    () =>
      new Promise<never>((_, reject) => {
        fail = () => reject(new Error("lost"));
      }),
  );
  await act(async () => device.serve("workflow", slow));
  expect(slow).toHaveBeenCalledTimes(1);
  await act(async () => device.serve("workflow", undefined));
  expect(el.textContent).not.toContain("offline");
  await act(async () => device.serve("workflow", async () => ({ board }) as never));
  expect(el.textContent).toContain("Recap");
  await act(async () => fail());
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect(el.textContent).toContain("Recap");
  await act(async () => device.serve("workflow", undefined));
  expect(el.textContent).not.toContain("Recap");
});

test("service directory readiness renders exact connection, auth, permission and unavailable states and recovers on arrival", async () => {
  const baseDir: ServiceDirectorySnapshot = {
    phase: "discovering",
    directoryMode: "authenticated",
    authState: "authenticated",
    did: me,
    city,
    ownerEpoch: 1,
    credentialGeneration: 1,
    services: ["workflow"],
    active: {},
    updatedAt: 1,
  };
  const { el, device, directory } = await waitingBoard(baseDir);
  expect(el.querySelector('[aria-busy="true"]')?.getAttribute("aria-label")).toBe("Connecting…");
  expect(el.textContent).not.toContain("Try Again");

  await act(async () => directory.set({ ...baseDir, phase: "offline", updatedAt: 2 }));
  expect(el.textContent).toContain("Reconnecting…");
  expect(el.textContent).not.toContain("Try Again");

  await act(async () => directory.set({ ...baseDir, phase: "ready", authState: "auth_failed", updatedAt: 3 }));
  expect(el.textContent).toContain("Sign in again to continue.");
  expect(el.textContent).not.toContain("Try Again");

  const forbiddenEl = document.createElement("div");
  document.body.append(forbiddenEl);
  const forbiddenRoot = createRoot(forbiddenEl);
  onTestFinished(async () => {
    await act(async () => forbiddenRoot.unmount());
  });
  const noopCommands = bindCommands(boardCommands({ execute: async () => ({ ok: true as const, data: { board } }) }), "board");
  const t = ((s: string) => s) as BoardProps["t"];
  await act(async () =>
    forbiddenRoot.render(
      <Board
        commands={noopCommands}
        t={t}
        go={vi.fn()}
        sub=""
        state={{ scope: `${city}/${me}`, readiness: "forbidden" }}
        readOnly={false}
      />,
    ),
  );
  expect(forbiddenEl.textContent).toContain("You don’t have access to this service.");
  expect(forbiddenEl.textContent).not.toContain("Try Again");

  await act(async () => directory.set({ ...baseDir, phase: "unavailable", updatedAt: 4 }));
  expect(el.textContent).toContain("Service is temporarily unavailable.");
  const retry = el.querySelector<HTMLButtonElement>(".cb-empty button");
  expect(retry?.textContent).toBe("Try Again");
  await act(async () => retry?.click());
  expect(el.textContent).toContain("Service is temporarily unavailable.");

  await act(async () => {
    directory.set({ ...baseDir, phase: "ready", active: { workflow: "city" }, updatedAt: 5 });
    device.serve("workflow", async () => ({ board }) as never);
  });
  expect(el.textContent).toContain("Recap");
  expect(el.textContent).not.toContain("Try Again");
});

const subtitles = {
  id: "translation",
  name: "Replay subtitles",
  agentId: "replay",
  status: "draft",
  revision: 2,
  budgetMicros: 250000,
  monthlyMicros: 1500000,
  spent: 120000,
  held: 20000,
};

const transcription = {
  id: "transcription",
  name: "Replay transcription",
  agentId: "replay",
  status: "active",
  revision: 1,
  budgetMicros: 300000,
  monthlyMicros: 2000000,
  spent: 50000,
  held: 0,
};

test("public services including Replay transcription configure and confirm inside Workflows Orchestration", async () => {
  const { el, clickExact, execute } = await draw("?tab=orchestration", false, {
    ...board,
    services: [subtitles, transcription],
    agents: [...board.agents, { id: "inactive", name: "Inactive", duty: "Assist", status: "paused", revision: 1 }],
  });
  expect(el.textContent).toContain("Replay subtitles");
  expect(el.textContent).toContain("Replay transcription");
  await clickExact("Enable", "summary");
  expect(el.querySelector("details[open]")?.textContent).toContain("Replay");
  expect(el.querySelector("details[open]")?.textContent).toContain("$0.25");
  expect(el.querySelector("details[open]")?.textContent).toContain("$1.50");
  expect(execute).toHaveBeenCalledTimes(1);
  await clickExact("Enable");
  expect(execute).toHaveBeenLastCalledWith({ action: "enableService", id: "translation", revision: 2, confirmed: true }, undefined);
  await clickExact("Edit");
  expect(el.querySelector('option[value="recap"],option[value="feed"],option[value="inactive"]')).toBeNull();
  expect(el.querySelector('option[value="replay"]')).toBeTruthy();
  await clickExact("Save Draft");
  expect(execute).toHaveBeenLastCalledWith(
    {
      action: "saveService",
      id: "translation",
      revision: 2,
      service: { agentId: "replay", budgetMicros: 250000, monthlyMicros: 1500000 },
    },
    undefined,
  );
});

test("service work has its own cancel control and shares unified Workflows Tasks and Costs filters", async () => {
  const work = { ...task, roomId: "", ruleId: subtitles.id, status: "running", canRetry: true };
  const { el, clickExact, execute } = await draw("?task=job", false, {
    ...board,
    rooms: [],
    services: [{ ...subtitles, status: "active" }, transcription],
    tasks: [work],
  });
  expect(el.textContent).toContain("Replay subtitles");
  expect(el.textContent).not.toContain("Retry");
  await clickExact("Stop Task", "summary");
  expect(execute).toHaveBeenCalledTimes(1);
  await clickExact("Stop Task");
  expect(execute).toHaveBeenLastCalledWith({ action: "cancelServiceTask", id: "job", revision: 4, confirmed: true }, undefined);
  for (const tab of ["Workflows", "Costs"]) {
    await clickExact(tab);
    expect(el.querySelector('option[value="translation"]')?.textContent).toBe("Replay subtitles");
    expect(el.querySelector('option[value="transcription"]')?.textContent).toBe("Replay transcription");
  }
  await clickExact("Workflows");
  expect(el.textContent).toContain(work.title);
  await clickExact("Orchestration");
  await clickExact("Pause");
  expect(execute).toHaveBeenLastCalledWith({ action: "pauseService", id: "translation", revision: 2 }, undefined);
});

test("closed cities hide all service controls in Orchestration", async () => {
  const { el } = await draw("?tab=orchestration", true, { ...board, services: [subtitles] });
  expect(el.textContent).toContain(subtitles.name);
  expect(el.querySelector("fieldset,form,.cb-confirm")).toBeNull();
});

test("an unavailable agent cannot resume a paused service", async () => {
  const { el } = await draw("?tab=orchestration", false, {
    ...board,
    services: [{ ...subtitles, agentId: "former", status: "paused" }],
  });
  expect(el.textContent).toContain("This agent is unavailable.");
  expect(el.textContent).not.toContain("Resume");
  expect(el.textContent).toContain("Revoke");
});
