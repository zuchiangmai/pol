// @vitest-environment happy-dom

import { CAPABILITIES_OFF } from "@pol/app-kit";
import { act } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type CreateDraft, decodeDraft, encodeDraft } from "../src/client/jit.ts";
import type { ActionOutcome, Created, Ev, EvCity, EventSlotOwner, EvFields } from "../src/model.ts";
import { DEFAULT_APPS, type Drawn, draw, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const HOUR = 3_600_000;
const ME = data.ME;
const CITY = data.CITY;
const READING = data.READING;
const NEW_ID = `${ME}~made`;
const OK: ActionOutcome = { ok: true, data: undefined };
const REFUSED: ActionOutcome = { ok: false, error: { code: "forbidden", retryable: false, messageKey: "仅发起人可执行此操作" } };

const city: EvCity = { id: CITY, name: data.CITY_NAME, loaded: true, members: new Set([ME, data.ANN]), member: true, reviewer: false };

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};
const shown = (box: ParentNode, selector: string): Promise<void> =>
  vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 20_000 });
const button = (box: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const row = (box: ParentNode, id: string): HTMLElement | null => box.querySelector(`.ev-cap[data-cap="${id}"]`);
const toggle = (box: ParentNode, id: string): HTMLButtonElement | null => row(box, id)?.querySelector('[role="switch"]') ?? null;
const getIt = (box: ParentNode, id: string): HTMLButtonElement | null => row(box, id)?.querySelector(".ev-cap-get") ?? null;
const fromOf = (route: string): string => new URLSearchParams({ from: route }).toString();
const calls = (d: Drawn, name: string): unknown[][] => d.asked.filter(([what]) => what === name).map(([, ...args]) => args);

const MADE: Created = { id: NEW_ID, unfinished: [] };

const KEPT: CreateDraft = {
  v: 1,
  form: {
    title: "旧书市",
    start: "2026-12-20T19:00",
    end: "2026-12-20T21:00",
    tz: "UTC",
    place: "广场",
    about: "带书来",
    tags: ["书"],
  },
  agenda: [],
  repeat: { mode: "none", count: 4, skipped: [] },
  scope: "public",
  hosts: [ME],
  rules: { approve: true, plan: 30 },
  checkin: "self",
  selected: ["live"],
  style: { tint: "ocean", motif: "dots" },
  cover: null,
  focus: "poap",
};

function ev(id: string, over: Partial<Ev> = {}): Ev {
  return data.ev(id, ME, "读书会", Math.ceil(Date.now() / HOUR + 48) * HOUR, { place: "天台", ...over });
}

async function open(sub: string, events: readonly Ev[], over: Partial<Setting> = {}): Promise<Drawn> {
  drawn?.unmount();
  document.body.replaceChildren();
  drawn = await draw(sub, { me: ME, events, city, title: "events", ...over });
  await settle();
  return drawn;
}

async function fill(box: HTMLElement, title = "读书会", place = "天台"): Promise<void> {
  await shown(box, ".ev-title-in");
  type(box.querySelector(".ev-title-in") as HTMLTextAreaElement, title);
  type(box.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement, place);
  await settle();
}

const publish = async (box: HTMLElement): Promise<void> => {
  (box.querySelector(".ev-go") as HTMLButtonElement).click();
  await settle();
};

describe("the create page lists each capability on its own", () => {
  test("check-in and live are basic; the plugins follow; a city service the city does not run is not offered", async () => {
    const { box } = await open("new", []);
    await shown(box, ".ev-caps");
    const ids = [...box.querySelectorAll<HTMLElement>(".ev-cap")].map((x) => x.dataset.cap);
    expect(ids).toEqual(["checkin", "live", "poap", "archive", "zutalk", "echo", "post", "podcast"]);
    const groups = [...box.querySelectorAll<HTMLElement>(".ev-cap-group")].map((g) => g.getAttribute("aria-label"));
    expect(groups).toEqual(["基础功能", "插件功能"]);
    for (const id of ["checkin", "live", "archive", "echo"]) {
      expect(toggle(box, id)?.getAttribute("aria-checked")).toBe("false");
      expect(getIt(box, id)).toBeNull();
    }
    for (const id of ["poap", "zutalk", "post", "podcast"]) {
      expect(toggle(box, id)).toBeNull();
      expect(getIt(box, id)?.textContent).toBe("去启用");
    }
    expect(row(box, "sola")).toBeNull();
    expect(row(box, "live")?.textContent).toContain("现场互动");
    expect(row(box, "live")?.querySelector(".ev-cap-sub")?.textContent).not.toBe("");
  });

  test("with every capability off, the event is published without any switch, and without live or check-in", async () => {
    const d = await open("new", [], { actions: { create: async () => MADE } });
    await fill(d.box);
    await publish(d.box);
    const [made] = calls(d, "create")[0] as [EvFields];
    expect(made).toMatchObject({ title: "读书会", place: "天台" });
    expect(made).not.toHaveProperty("live");
    expect(made).not.toHaveProperty("checkin");
    expect(calls(d, "setCapability")).toEqual([]);
    expect(d.went).toEqual([`/events/${NEW_ID}`]);
    expect(d.said.filter((x) => x.startsWith("!"))).toEqual([]);
  });

  test("turning on live alone turns on nothing else: no check-in, no 纪念章, one switch for live", async () => {
    const made = ev(NEW_ID, { live: true });
    const d = await open("new", [], {
      actions: { create: async () => MADE, setCapability: async () => OK },
      device: { latest: (id) => (id === NEW_ID ? made : undefined) },
    });
    await fill(d.box);
    toggle(d.box, "live")?.click();
    await settle();
    expect(toggle(d.box, "live")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle(d.box, "checkin")?.getAttribute("aria-checked")).toBe("false");
    expect(toggle(d.box, "archive")?.getAttribute("aria-checked")).toBe("false");
    await publish(d.box);
    const [fields] = calls(d, "create")[0] as [EvFields];
    expect(fields.live).toBe(true);
    expect(fields).not.toHaveProperty("checkin");
    expect(calls(d, "create")[0]?.[2]).toEqual(["live"]);
    expect(calls(d, "setCapability")).toEqual([]);
    expect(d.went).toEqual([`/events/${NEW_ID}`]);
  });

  test("a plugin switched on is written for the new event, and check-in goes with the rules", async () => {
    const made = ev(NEW_ID);
    const d = await open("new", [], {
      actions: { create: async () => MADE, setCapability: async () => OK },
      device: { latest: (id) => (id === NEW_ID ? made : undefined) },
    });
    await fill(d.box);
    toggle(d.box, "archive")?.click();
    toggle(d.box, "checkin")?.click();
    await settle();
    button(row(d.box, "checkin") as HTMLElement, "发起人核验")?.click();
    await settle();
    await publish(d.box);
    const [fields] = calls(d, "create")[0] as [EvFields];
    expect(fields.checkin).toBe("host");
    expect(fields).not.toHaveProperty("live");
    expect(calls(d, "create")[0]?.[2]).toEqual(["archive"]);
    expect(calls(d, "setCapability")).toEqual([]);
  });

  test("an event made with 纪念章 on goes to its settings, where the keepsake's issuing is set up", async () => {
    const d = await open("new", [], {
      actions: { create: async () => MADE, setCapability: async () => OK },
      apps: [...DEFAULT_APPS, "poap"],
    });
    await fill(d.box);
    toggle(d.box, "poap")?.click();
    await settle();
    expect(toggle(d.box, "poap")?.getAttribute("aria-checked")).toBe("true");
    await publish(d.box);
    expect(calls(d, "create")[0]?.[2]).toEqual(["poap"]);
    expect(d.went).toEqual([`/events/${NEW_ID}/manage/settings`]);
    expect(d.said).toEqual(["活动已建好，在设置里选好纪念章怎么发放"]);
  });

  test("an event made with a switch left unwritten goes to its own settings to finish, and is never made again", async () => {
    const d = await open("new", [], { actions: { create: async () => ({ id: NEW_ID, unfinished: ["echo"] }) } });
    await fill(d.box);
    toggle(d.box, "echo")?.click();
    await settle();
    await publish(d.box);
    expect(calls(d, "create")).toHaveLength(1);
    expect(d.said).toEqual(["!活动已建好，有 1 项没设成，请在设置里再开一次"]);
    expect(d.went).toEqual([`/events/${NEW_ID}/manage/settings`]);
  });

  test("a series that stops partway goes to the first event made, so publishing again cannot make it twice", async () => {
    const draft: CreateDraft = { ...KEPT, repeat: { mode: "weekly", count: 3, skipped: [] }, selected: [] };
    let n = 0;
    const d = await open("new", [], {
      actions: {
        draft: async () => encodeDraft(draft),
        create: async () => {
          n += 1;
          if (n === 2) throw new Error("没有网络");
          return { id: `${ME}~s${n}`, unfinished: [] };
        },
      },
    });
    await shown(d.box, ".ev-caps");
    await settle();
    await publish(d.box);
    expect(calls(d, "create")).toHaveLength(2);
    expect(d.said).toEqual(["!已建好 1 场，后面的没建成：没有网络"]);
    expect(d.went).toEqual([`/events/${ME}~s1`]);
  });

  test("a create the model refuses with its switches is said on the form, and nothing is left half made", async () => {
    const d = await open("new", [], {
      actions: {
        create: async () => {
          throw new Error("这个能力不在本场可选范围内");
        },
      },
    });
    await fill(d.box);
    toggle(d.box, "echo")?.click();
    await settle();
    await publish(d.box);
    expect(calls(d, "create")).toHaveLength(1);
    expect(calls(d, "create")[0]?.[2]).toEqual(["echo"]);
    expect(calls(d, "setCapability")).toEqual([]);
    expect(d.box.textContent).toContain("这个能力不在本场可选范围内");
    expect(d.went).toEqual([]);
  });

  test("the toolbox place is handed a create-page owner, and nothing is drawn around it", async () => {
    const owners: EventSlotOwner[] = [];
    const renderSlot = ((name: string, owner: EventSlotOwner) => {
      if (name === "events.toolbox") owners.push(owner);
      return null;
    }) as Setting["renderSlot"];
    const { box } = await open("new", [], renderSlot ? { renderSlot } : {});
    await shown(box, ".ev-caps");
    expect(owners.at(-1)).toEqual({
      event: { city: CITY, event: "new" },
      sub: "new",
      phase: "before",
      surface: "create",
      role: "host",
      from: "/events/new",
    });
    expect(box.querySelector(".ev-toolbox")).toBeNull();
  });
});

describe("going to the workshop for an app keeps the form", () => {
  test("去启用 explains in a sheet; going keeps the draft as written, the capability still off, then opens the workshop", async () => {
    const d = await open("new", []);
    await fill(d.box, "旧书市", "广场");
    toggle(d.box, "live")?.click();
    await settle();
    getIt(d.box, "poap")?.click();
    await settle();
    const sheet = document.querySelector<HTMLElement>(".ui-sheet.ev-sheet.ev-jit");
    expect(sheet).not.toBeNull();
    expect(sheet?.textContent).toContain("纪念章");
    button(sheet as HTMLElement, "前往工坊启用")?.click();
    await settle();
    const kept = calls(d, "keepDraft");
    expect(kept).toHaveLength(1);
    const [key, text] = kept[0] as [string, string];
    expect(key).toBe("new");
    const draft = decodeDraft(text);
    expect(draft?.form).toMatchObject({ title: "旧书市", place: "广场" });
    expect(draft?.selected).toEqual(["live"]);
    expect(draft?.focus).toBe("poap");
    expect(d.went).toEqual(["/workshop/poap?from=%2Fevents%2Fnew"]);
    expect(calls(d, "setCapability")).toEqual([]);
    expect(calls(d, "create")).toEqual([]);
  });

  test("Escape closes the sheet, keeps nothing, and gives focus back to 去启用", async () => {
    const d = await open("new", []);
    await shown(d.box, ".ev-caps");
    const get = getIt(d.box, "post") as HTMLButtonElement;
    get.focus();
    get.click();
    await settle();
    const sheet = document.querySelector<HTMLElement>(".ev-jit") as HTMLElement;
    expect(sheet).not.toBeNull();
    sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await settle();
    expect(document.querySelector(".ev-jit")).toBeNull();
    expect(document.activeElement).toBe(get);
    expect(calls(d, "keepDraft")).toEqual([]);
    expect(d.went).toEqual([]);
  });

  test("coming back, the draft is restored whole, the app's capability is left off and focused, and the draft let go", async () => {
    const draft = KEPT;
    const d = await open("new", [], { actions: { draft: async () => encodeDraft(draft) }, apps: ["live", "archive", "echo", "poap"] });
    await shown(d.box, ".ev-caps");
    await settle();
    expect((d.box.querySelector(".ev-title-in") as HTMLTextAreaElement).value).toBe("旧书市");
    expect((d.box.querySelector("textarea.ev-about-inline") as HTMLTextAreaElement).value).toBe("带书来");
    expect(toggle(d.box, "live")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle(d.box, "checkin")?.getAttribute("aria-checked")).toBe("true");
    expect(toggle(d.box, "poap")?.getAttribute("aria-checked")).toBe("false");
    expect(document.activeElement).toBe(toggle(d.box, "poap"));
    expect(d.box.querySelector(".ev-create-poster")?.getAttribute("data-motif")).toBe("dots");
    expect(calls(d, "keepDraft")).toEqual([["new", ""]]);
  });

  test("a draft that comes back late fills only what was not typed meanwhile, takes no focus, and is let go", async () => {
    let answer: (text: string) => void = () => {};
    const late = (): Promise<string> =>
      new Promise<string>((done) => {
        answer = done;
      });
    const d = await open("new", [], { actions: { draft: late }, apps: ["live", "archive", "echo", "poap"] });
    await shown(d.box, ".ev-caps");
    const title = d.box.querySelector<HTMLTextAreaElement>(".ev-title-in");
    if (!title) throw new Error("no title");
    title.focus();
    await act(async () => type(title, "新写的标题"));
    expect(calls(d, "keepDraft")).toEqual([]);
    await act(async () => answer(encodeDraft(KEPT)));
    await settle();
    expect(title.value).toBe("新写的标题");
    expect((d.box.querySelector("textarea.ev-about-inline") as HTMLTextAreaElement).value).toBe("带书来");
    expect(toggle(d.box, "live")?.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(title);
    expect(calls(d, "keepDraft")).toEqual([["new", ""]]);
  });

  test("a page left before its draft comes back lets the draft be, to come back next time", async () => {
    let answer: (text: string) => void = () => {};
    const late = (): Promise<string> =>
      new Promise<string>((done) => {
        answer = done;
      });
    const d = await open("new", [], { actions: { draft: late } });
    await d.at("");
    await settle();
    await act(async () => answer(encodeDraft(KEPT)));
    await settle();
    expect(calls(d, "keepDraft")).toEqual([]);
  });

  test("a draft that cannot be read is kept for another try, and the page says so", async () => {
    const d = await open("new", [], {
      actions: {
        draft: async () => {
          throw new Error("disk");
        },
      },
    });
    await shown(d.box, ".ev-caps");
    await settle();
    expect((d.box.querySelector(".ev-title-in") as HTMLTextAreaElement).value).toBe("");
    expect(calls(d, "keepDraft")).toEqual([]);
    expect(d.said).toEqual(["!没能读回刚才的草稿，它还留在这台设备上，可刷新再试"]);
  });

  test("a draft not of the form's shape is let go and the form starts empty", async () => {
    const d = await open("new", [], { actions: { draft: async () => '{"v":1,"form":"javascript:alert(1)"}' } });
    await shown(d.box, ".ev-caps");
    await settle();
    expect((d.box.querySelector(".ev-title-in") as HTMLTextAreaElement).value).toBe("");
    expect(calls(d, "keepDraft")).toEqual([["new", ""]]);
  });

  test("a copy keeps its draft under its own key and comes back to the copy page", async () => {
    const like = ev(READING, { capabilities: { ...CAPABILITIES_OFF, archive: { enabled: true, source: "record" } } });
    const d = await open(`new/copy/${READING}`, [like]);
    await shown(d.box, ".ev-caps");
    expect(toggle(d.box, "archive")?.getAttribute("aria-checked")).toBe("true");
    getIt(d.box, "zutalk")?.click();
    await settle();
    button(document.querySelector(".ev-jit") as HTMLElement, "前往工坊启用")?.click();
    await settle();
    expect((calls(d, "keepDraft")[0] as [string, string])[0]).toBe(`copy:${READING}`);
    expect(d.went).toEqual([`/workshop/zutalk?${fromOf(`/events/new/copy/${READING}`)}`]);
  });
});

describe("the edit page holds the content, the settings page the rules", () => {
  test("the edit page has no rules, no hosts, no 记录员, and leads to settings", async () => {
    const { box } = await open(`${READING}/edit`, [ev(READING, { crew: [data.BEN] })]);
    await shown(box, ".ev-title-in");
    expect(box.querySelector(".ev-opts")).toBeNull();
    expect(box.querySelector(".ev-caps")).toBeNull();
    expect(box.querySelector(".ev-hosts-card")).toBeNull();
    expect(box.textContent).not.toContain("记录员");
    expect(box.textContent).not.toContain("需要审批");
    const link = box.querySelector<HTMLAnchorElement>(`a[href="/events/${READING}/manage/settings"]`);
    expect(link).not.toBeNull();
  });

  test("saving the content sends none of the rules", async () => {
    const d = await open(`${READING}/edit`, [ev(READING, { approve: true, plan: 9, live: true })], { actions: { edit: async () => {} } });
    await shown(d.box, ".ev-title-in");
    type(d.box.querySelector(".ev-title-in") as HTMLTextAreaElement, "读书夜");
    await settle();
    button(d.box, "保存")?.click();
    await settle();
    const [, patch] = calls(d, "edit")[0] as [string, EvFields];
    expect(patch).toEqual({ title: "读书夜" });
  });
});

describe("the settings page changes rules and capabilities", () => {
  const settings = `${READING}/manage/settings`;
  const key = { city: CITY, event: READING };

  test("approval and the plan's switch save at once; omitted stays, null clears", async () => {
    const d = await open(settings, [ev(READING)], { actions: { saveRules: async () => OK } });
    await shown(d.box, ".ev-opts");
    const [approve, plan] = [...d.box.querySelectorAll<HTMLButtonElement>('.ev-opts [role="switch"]')];
    approve?.click();
    await settle();
    expect(calls(d, "saveRules")).toEqual([[{ key, patch: { approve: true } }]]);
    plan?.click();
    await settle();
    expect(calls(d, "saveRules").at(-1)).toEqual([{ key, patch: { plan: 20 } }]);
    plan?.click();
    await settle();
    expect(calls(d, "saveRules").at(-1)).toEqual([{ key, patch: { plan: null } }]);
  });

  test("typing a plan waits, then saves once", async () => {
    const d = await open(settings, [ev(READING, { plan: 12 })], { actions: { saveRules: async () => OK } });
    await shown(d.box, ".ev-stepper-n");
    vi.useFakeTimers();
    const input = d.box.querySelector(".ev-stepper-n") as HTMLInputElement;
    act(() => type(input, "4"));
    act(() => type(input, "45"));
    expect(calls(d, "saveRules")).toEqual([]);
    await act(async () => vi.advanceTimersByTime(900));
    expect(calls(d, "saveRules")).toEqual([[{ key, patch: { plan: 45 } }]]);
  });

  test("live and check-in are rules: they save through saveRules, each alone", async () => {
    const d = await open(settings, [ev(READING)], { actions: { saveRules: async () => OK } });
    await shown(d.box, ".ev-caps");
    toggle(d.box, "live")?.click();
    await settle();
    expect(calls(d, "saveRules")).toEqual([[{ key, patch: { live: true } }]]);
    toggle(d.box, "checkin")?.click();
    await settle();
    expect(calls(d, "saveRules").at(-1)).toEqual([{ key, patch: { checkin: "self" } }]);
    expect(calls(d, "edit")).toEqual([]);
    expect(calls(d, "setCapability")).toEqual([]);
  });

  test("a plugin switch writes the capability; turning one off keeps nothing else", async () => {
    const on = ev(READING, { capabilities: { ...CAPABILITIES_OFF, archive: { enabled: true, source: "record" } } });
    const d = await open(settings, [on], { actions: { setCapability: async () => OK } });
    await shown(d.box, ".ev-caps");
    expect(toggle(d.box, "archive")?.getAttribute("aria-checked")).toBe("true");
    toggle(d.box, "archive")?.click();
    await settle();
    expect(calls(d, "setCapability")).toEqual([[{ key, capability: "archive", enabled: false }]]);
    expect(toggle(d.box, "archive")?.getAttribute("aria-checked")).toBe("false");
    toggle(d.box, "echo")?.click();
    await settle();
    expect(calls(d, "setCapability").at(-1)).toEqual([{ key, capability: "echo", enabled: true }]);
  });

  test("a refused switch is said and goes back as it was", async () => {
    const d = await open(settings, [ev(READING)], { actions: { setCapability: async () => REFUSED, saveRules: async () => REFUSED } });
    await shown(d.box, ".ev-caps");
    toggle(d.box, "archive")?.click();
    await settle();
    expect(d.said).toContain("!仅发起人可执行此操作");
    expect(toggle(d.box, "archive")?.getAttribute("aria-checked")).toBe("false");
    toggle(d.box, "live")?.click();
    await settle();
    expect(d.said.filter((x) => x === "!仅发起人可执行此操作")).toHaveLength(2);
  });

  test("an app not installed leads to the workshop and back to settings", async () => {
    const d = await open(settings, [ev(READING)]);
    await shown(d.box, ".ev-caps");
    getIt(d.box, "podcast")?.click();
    await settle();
    button(document.querySelector(".ev-jit") as HTMLElement, "前往工坊启用")?.click();
    await settle();
    expect(d.went).toEqual([`/workshop/podcast?${fromOf(`/events/${READING}/manage/settings`)}`]);
    expect(calls(d, "keepDraft")).toEqual([]);
  });

  test("the collaborators panel holds the hosts and 记录员; the toolbox gets a settings owner", async () => {
    const owners: [string, unknown][] = [];
    const renderSlot = ((name: string, owner: unknown) => {
      owners.push([name, owner]);
      return null;
    }) as Setting["renderSlot"];
    const d = await open(settings, [ev(READING, { crew: [data.BEN], live: true })], renderSlot ? { renderSlot } : {});
    await shown(d.box, ".ev-caps");
    const panels = [...d.box.querySelectorAll<HTMLElement>(".ev-panel-h")].map((x) => x.textContent);
    expect(panels.slice(0, 3)).toEqual(["报名规则", "本场启用", "协作者"]);
    expect(d.box.querySelector(".ev-hosts")).not.toBeNull();
    expect(d.box.textContent).toContain("记录员 1 人");
    const places = new Map(owners);
    expect(places.get("events.toolbox")).toEqual({
      event: key,
      sub: READING,
      phase: "before",
      surface: "settings",
      role: "host",
      from: `/events/${READING}/manage/settings`,
    });
    expect(places.has("events.poap")).toBe(false);
    expect(places.has("events.says")).toBe(false);
  });

  test("written offline, the rules and a switched capability say they are not sent yet", async () => {
    const offline = ev(READING, {
      pending: true,
      capabilities: { ...CAPABILITIES_OFF, archive: { enabled: true, source: "record", pending: true } },
    });
    const d = await open(settings, [offline]);
    await shown(d.box, ".ev-caps");
    const [rules, caps] = [...d.box.querySelectorAll<HTMLElement>(".ev-panel")];
    expect(rules?.querySelector(".unsent")).not.toBeNull();
    expect(row(caps as HTMLElement, "archive")?.querySelector(".unsent")).not.toBeNull();
    expect(row(caps as HTMLElement, "live")?.querySelector(".unsent")).toBeNull();

    const synced = await open(settings, [ev(READING)]);
    await shown(synced.box, ".ev-caps");
    expect(synced.box.querySelector(".ev-settings-tab .unsent")).toBeNull();
  });

  test("someone who is not a host does not reach the settings page", async () => {
    const theirs = data.ev(data.TEA, data.ANN, "茶会", Date.now() + 48 * HOUR);
    const d = await open(`${data.TEA}/manage/settings`, [theirs]);
    await settle();
    expect(d.box.querySelector(".ev-caps")).toBeNull();
    expect(d.box.querySelector(".ev-opts")).toBeNull();
  });
});
