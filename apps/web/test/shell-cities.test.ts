// @vitest-environment happy-dom
//
// The cities the city's sheet lists to switch to (shell/cities.ts and the
// sheet in city-status.ts): an address a person types read as a site, the
// sites this device remembers (newest first, never this one, at most twenty),
// the site a person came from, the cities the city index finds by name, and
// the sheet that lists this city with how the person stands in it and what it
// says it is, the others, a visitor's 申请加入 (signed at once, then 待准入 in
// its place), and the cities found for a name as it is typed.

import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { type CityPlaces, mountCityStatus } from "../src/city-status.ts";
import {
  cameFrom,
  cityAtSite,
  type FoundCity,
  forgetCity,
  type KnownCity,
  knownCities,
  originOf,
  rememberCity,
  searchCities,
  switchTo,
} from "../src/shell/cities.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// happy-dom has no <dialog> methods of its own.
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

function memory(): Pick<Storage, "getItem" | "setItem"> {
  const kept = new Map<string, string>();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
}

const HERE = "https://polis.exe.xyz";
const INDEX = "https://plc.zuzalu.ink/cities";
const city = (origin: string, name = new URL(origin).host): KnownCity => ({ origin, did: `did:zu:${name.length}`, name });
/** A host that answers every request with this body. */
const answer = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
/** No way to any host: the device is offline. */
const down = (async () => {
  throw new TypeError("Failed to fetch");
}) as unknown as typeof fetch;

test("an address a person types is read as a site: a bare host is https, this computer is http", () => {
  expect(originOf("zuchiangmai.com")).toBe("https://zuchiangmai.com");
  expect(originOf(" https://zuchiangmai.com/events/x ")).toBe("https://zuchiangmai.com");
  expect(originOf("localhost:8993")).toBe("http://localhost:8993");
  expect(originOf("127.0.0.1:8993/app")).toBe("http://127.0.0.1:8993");
  for (const bad of ["", "not a site", "ftp://example.com", "zuchiangmai", "javascript:alert(1)"]) expect(originOf(bad)).toBeUndefined();
});

test("the sites remembered: newest first, one each, never this site's own, at most twenty", () => {
  const storage = memory();
  rememberCity(storage, city("https://a.example"), HERE);
  rememberCity(storage, city("https://b.example"), HERE);
  rememberCity(storage, city("https://a.example", "A 城"), HERE);
  rememberCity(storage, city(HERE), HERE);
  expect(knownCities(storage).map((x) => [x.origin, x.name])).toEqual([
    ["https://a.example", "A 城"],
    ["https://b.example", "b.example"],
  ]);
  forgetCity(storage, "https://a.example");
  expect(knownCities(storage).map((x) => x.origin)).toEqual(["https://b.example"]);
  for (let i = 0; i < 25; i++) rememberCity(storage, city(`https://c${i}.example`), HERE);
  expect(knownCities(storage)).toHaveLength(20);
  expect(knownCities(storage)[0]?.origin).toBe("https://c24.example");
  // What does not read as the list is no list.
  storage.setItem("pol.cities", "{not json");
  expect(knownCities(storage)).toEqual([]);
});

test("a switch says where the person came from, and the site they land on reads it", () => {
  const to = switchTo("https://zuchiangmai.com", HERE);
  expect(to).toBe("https://zuchiangmai.com/?from=https%3A%2F%2Fpolis.exe.xyz");
  expect(cameFrom(new URL(to).search)).toBe(HERE);
  expect(cameFrom("?from=not%20a%20site")).toBeUndefined();
  expect(cameFrom("")).toBeUndefined();
});

test("a site is a city when its host's pol-city names one; its name, else the site's host name", async () => {
  expect(await cityAtSite("https://a.example", answer({ did: "did:zu:a", name: "A 城" }))).toEqual({
    origin: "https://a.example",
    did: "did:zu:a",
    name: "A 城",
  });
  expect((await cityAtSite("https://b.example", answer({ did: "did:zu:b", name: "" })))?.name).toBe("b.example");
  expect(await cityAtSite("https://c.example", answer({ name: "no did" }))).toBeUndefined();
  expect(await cityAtSite("https://d.example", answer({}, false))).toBeUndefined();
  expect(await cityAtSite("https://e.example", down)).toBeUndefined();
});

test("the city index finds cities by a name: its answers in its order, what was typed in the address it asks", async () => {
  const asked: string[] = [];
  const index = (async (url: string) => {
    asked.push(url);
    return {
      ok: true,
      json: async () => ({
        cities: [
          { did: "did:zu:t", name: "zutest", about: "测试城", origin: HERE, handle: "polis.exe.xyz" },
          { did: "did:zu:c", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" },
        ],
      }),
    };
  }) as unknown as typeof fetch;
  expect(await searchCities(INDEX, "zu 城", index)).toEqual([
    { did: "did:zu:t", name: "zutest", about: "测试城", origin: HERE, handle: "polis.exe.xyz" },
    { did: "did:zu:c", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" },
  ]);
  expect(asked).toEqual([`${INDEX}?q=zu%20%E5%9F%8E&limit=20`]);
});

test("an answer that names no DID or no site of its own is dropped; an index that answers no list gives no answer", async () => {
  const cities = [
    { did: "did:zu:a", name: "A 城", origin: "https://a.example" },
    { did: "zu:b", name: "no DID", origin: "https://b.example" },
    { did: "did:zu:c", name: "a page, not a site", origin: "https://c.example/city" },
    { did: "did:zu:d", name: "not the web", origin: "javascript:alert(1)" },
    { did: "did:zu:e", origin: "https://e.example" },
    "did:zu:f",
    null,
    { did: "did:zu:g", name: "", origin: "https://g.example", about: 3, handle: "" },
  ];
  expect(await searchCities(INDEX, "x", answer({ cities }))).toEqual([
    { did: "did:zu:a", name: "A 城", origin: "https://a.example" },
    { did: "did:zu:g", name: "g.example", origin: "https://g.example" },
  ]);
  expect(await searchCities(INDEX, "x", answer({ cities: "all" }))).toBeUndefined();
  expect(await searchCities(INDEX, "x", answer(null))).toBeUndefined();
  expect(await searchCities(INDEX, "x", answer({ cities }, false))).toBeUndefined();
  const garbled = (async () => ({
    ok: true,
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
  })) as unknown as typeof fetch;
  expect(await searchCities(INDEX, "x", garbled)).toBeUndefined();
});

test("with no way to the city index (offline) a name finds nothing, and nothing goes wrong", async () => {
  expect(await searchCities(INDEX, "zutest", down)).toBeUndefined();
});

test("the sheet lists this city with how the person stands in it, the others to switch to, and a visitor's 申请加入", async () => {
  const went: string[] = [];
  let visiting = true;
  // Kept by DID (zumind 0157): a city visited, which leaves the list with ×.
  const others = [{ did: "did:zu:cm", name: "Zuzalu ChiangMai" }];
  const status = mountCityStatus(
    new Context(),
    { name: () => "zutest", sigil: () => document.createElement("i"), about: () => "在清迈的一座城，欢迎来访" },
    {
      here: () => "did:zu:6",
      role: () => (visiting ? "参观" : "协调者"),
      visiting: () => visiting,
      waiting: () => false,
      known: () => others,
      fresh: () => false,
      sigil: () => document.createElement("i"),
      go: (did) => went.push(`go ${did}`),
      add: async (address) => {
        went.push(`add ${address}`);
        return address === "zuchiangmai.com";
      },
      search: async () => undefined,
      pick: (found) => went.push(`pick ${found.origin}`),
      forget: (did) => went.push(`forget ${did}`),
      apply: async () => void went.push("apply"),
    },
  );
  status.open();
  const sheet = document.querySelector(".city-sheet") as HTMLDialogElement;
  const rows = () => [...sheet.querySelectorAll(".city-pick")].map((r) => r.textContent);
  expect(sheet.querySelector("h2")?.textContent).toBe("城");
  // With the city in reach and nothing waiting, the sheet says nothing about the link.
  expect(sheet.querySelector(".city-sheet-note")).toBeNull();
  expect(sheet.textContent).not.toMatch(/连|对齐|送出/);
  // This city with what its card says it is under its name, whole.
  expect(rows()).toEqual(["zutest在清迈的一座城，欢迎来访参观✓", "Zuzalu ChiangMai"]);
  expect(sheet.querySelector(".city-pick.on .city-about")?.textContent).toBe("在清迈的一座城，欢迎来访");
  // A visitor's one main action is asking to join; 确定 is then the plain one.
  const buttons = [...sheet.querySelectorAll(".city-sheet-ok")];
  expect(buttons.map((b) => [b.textContent, b.classList.contains("plain")])).toEqual([
    ["申请加入", false],
    ["确定", true],
  ]);
  (buttons[0] as HTMLButtonElement).click();
  await vi.waitFor(() => expect(went).toEqual(["apply"]));
  // Another city: to its site.
  status.open();
  (sheet.querySelectorAll("button.city-pick")[0] as HTMLButtonElement).click();
  // An address that is no city's site says so, and keeps what was typed.
  status.open();
  const field = sheet.querySelector(".city-add input") as HTMLInputElement;
  field.value = "example.com";
  field.dispatchEvent(new Event("input"));
  (sheet.querySelector(".city-add") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() => expect((sheet.querySelector(".city-add-wrong") as HTMLElement).hidden).toBe(false));
  // Removed from the list.
  (sheet.querySelector(".city-drop") as HTMLButtonElement).click();
  expect(went).toEqual(["apply", "go did:zu:cm", "add example.com", "forget did:zu:cm"]);
  // A coordinator here has no 申请加入.
  visiting = false;
  status.open();
  expect([...sheet.querySelectorAll(".city-sheet-ok")].map((b) => b.textContent)).toEqual(["确定"]);
  expect(rows()[0]).toBe("zutest在清迈的一座城，欢迎来访协调者✓");
});

test("a visitor's 申请加入 signs at once and is pressed once; then the sheet says the join waits, in place of the button", async () => {
  let waiting = false;
  const asked: string[] = [];
  let settle: { done(): void; fail(err: Error): void } | undefined;
  const status = mountCityStatus(
    new Context(),
    { name: () => "zutest", sigil: () => document.createElement("i"), about: () => "" },
    {
      here: () => "did:zu:t",
      role: () => (waiting ? "待准入" : "参观"),
      visiting: () => true,
      waiting: () => waiting,
      known: () => [],
      fresh: () => false,
      sigil: () => document.createElement("i"),
      go: () => undefined,
      add: async () => true,
      search: async () => undefined,
      pick: () => undefined,
      forget: () => undefined,
      apply: () =>
        new Promise<void>((resolve, reject) => {
          asked.push("apply");
          settle = {
            done: () => {
              waiting = true;
              resolve();
            },
            fail: reject,
          };
        }),
    },
  );
  status.open();
  const sheet = [...document.querySelectorAll(".city-sheet")].at(-1) as HTMLDialogElement;
  const join = () => [...sheet.querySelectorAll<HTMLButtonElement>(".city-sheet-ok")].find((b) => b.textContent === "申请加入");
  const failed = () => sheet.querySelector(".city-sheet-note.bad");
  // A city that says nothing of itself: nothing under its name.
  expect(sheet.querySelector(".city-about")).toBeNull();
  // Pressed, it stays down while the join is signed, also when the sheet is drawn again meanwhile.
  join()?.click();
  expect(join()?.disabled).toBe(true);
  status.refresh();
  expect(join()?.disabled).toBe(true);
  // One that cannot be signed says why, and the button is back.
  settle?.fail(new Error("无法连接到本城。这一步需要联网。"));
  await vi.waitFor(() => expect(failed()?.textContent).toBe("无法连接到本城。这一步需要联网。"));
  expect(join()?.disabled).toBe(false);
  // Signed: the sheet says the join waits for a coordinator, and there is no second 申请加入.
  join()?.click();
  settle?.done();
  await vi.waitFor(() => expect(join()).toBeUndefined());
  expect(sheet.textContent).toContain("申请已发送，等待协调者准入");
  expect(failed()).toBeNull();
  expect(sheet.querySelector(".city-pick.on")?.textContent).toBe("zutest待准入✓");
  expect([...sheet.querySelectorAll(".city-sheet-ok")].map((b) => b.textContent)).toEqual(["确定"]);
  // Opened again later: the same.
  sheet.close();
  status.open();
  expect(join()).toBeUndefined();
  expect(sheet.textContent).toContain("申请已发送，等待协调者准入");
  expect(asked).toEqual(["apply", "apply"]);
});

test("with no list of cities the sheet says what the city is under its name", () => {
  const status = mountCityStatus(new Context(), {
    name: () => "zutest",
    sigil: () => document.createElement("i"),
    about: () => "一座测试城，用来试新功能，说明可以很长，换行显示，不截断",
  });
  status.open();
  const sheet = [...document.querySelectorAll(".city-sheet")].at(-1) as HTMLDialogElement;
  expect(sheet.querySelector(".city-sheet-head h2")?.textContent).toBe("zutest");
  expect(sheet.querySelector(".city-sheet-about")?.textContent).toBe("一座测试城，用来试新功能，说明可以很长，换行显示，不截断");
});

const zutest: FoundCity = { did: "did:zu:t", name: "zutest", origin: HERE, handle: "polis.exe.xyz" };
const chiangmai: FoundCity = { did: "did:zu:c", name: "Zuzalu ChiangMai", origin: "https://zuchiangmai.com" };

/** The sheet of a city named zutest, with what it is asked kept in `went`; `search` is the city index's part. */
function sheetOf(search: CityPlaces["search"], went: string[]) {
  const status = mountCityStatus(
    new Context(),
    { name: () => "zutest", sigil: () => document.createElement("i") },
    {
      here: () => zutest.did,
      role: () => "居民",
      visiting: () => false,
      waiting: () => false,
      known: () => [],
      fresh: () => false,
      sigil: () => document.createElement("i"),
      go: (did) => went.push(`go ${did}`),
      add: async (address) => {
        went.push(`add ${address}`);
        return true;
      },
      search,
      pick: (found) => went.push(`pick ${found.origin}`),
      forget: () => undefined,
      apply: async () => undefined,
    },
  );
  status.open();
  const sheet = [...document.querySelectorAll(".city-sheet")].at(-1) as HTMLDialogElement;
  const field = () => sheet.querySelector(".city-add input") as HTMLInputElement;
  return {
    status,
    field,
    type(text: string) {
      field().value = text;
      field().dispatchEvent(new Event("input"));
    },
    submit: () => (sheet.querySelector(".city-add") as HTMLFormElement).dispatchEvent(new Event("submit", { cancelable: true })),
    list: () => sheet.querySelector(".city-found") as HTMLElement,
    rows: () => [...sheet.querySelectorAll(".city-found .city-pick")],
    wrong: () => sheet.querySelector(".city-add-wrong") as HTMLElement,
  };
}

test("a city is found by its name as it is typed, this city marked as the current one, and 前往 goes to the first other", async () => {
  const went: string[] = [];
  let reachable = true;
  const sheet = sheetOf(async (q) => {
    went.push(`search ${q}`);
    if (!reachable) return undefined;
    return "zutest zuzalu".includes(q.toLowerCase()) ? [zutest, chiangmai] : [];
  }, went);
  expect(sheet.field().type).toBe("search");
  expect([sheet.field().placeholder, sheet.field().getAttribute("aria-label")]).toEqual(["城的名字或网址", "城的名字或网址"]);
  expect(sheet.list().hidden).toBe(true);
  sheet.type("zu");
  await vi.waitFor(() => expect(sheet.rows()).toHaveLength(2));
  expect(sheet.rows().map((r) => [r.tagName, r.textContent, r.getAttribute("aria-current")])).toEqual([
    ["DIV", "zutestpolis.exe.xyz✓", "true"],
    ["BUTTON", "Zuzalu ChiangMaizuchiangmai.com", null],
  ]);
  // The sheet drawn again (the status changes under it) keeps what was typed and what was found.
  sheet.status.open();
  expect(sheet.field().value).toBe("zu");
  expect(sheet.rows()).toHaveLength(2);
  (sheet.rows()[1] as HTMLButtonElement).click();
  // 前往 at once, before the index was asked for what is typed: it is asked then.
  sheet.type("zuzalu");
  sheet.submit();
  await vi.waitFor(() => expect(went).toHaveLength(4));
  // A name no city has: no list, and 前往 says so.
  sheet.type("nowhere");
  await vi.waitFor(() => expect(sheet.list().hidden).toBe(true));
  sheet.submit();
  await vi.waitFor(() => expect(sheet.wrong().hidden).toBe(false));
  expect(sheet.wrong().textContent).toBe("未找到此城");
  // With no way to the index (offline): no list and no word, and an address still goes to its city.
  sheet.type("zu");
  await vi.waitFor(() => expect(sheet.rows()).toHaveLength(2));
  reachable = false;
  sheet.type("zut");
  await vi.waitFor(() => expect(sheet.list().hidden).toBe(true));
  expect(sheet.wrong().hidden).toBe(true);
  sheet.type("zuchiangmai.com");
  sheet.submit();
  await vi.waitFor(() => expect(went.at(-1)).toBe("add zuchiangmai.com"));
  expect(went).toEqual([
    "search zu",
    "pick https://zuchiangmai.com",
    "search zuzalu",
    "pick https://zuchiangmai.com",
    "search nowhere",
    "search zu",
    "search zut",
    "add zuchiangmai.com",
  ]);
});

test("an answer that comes after a later question is dropped, and 前往 with only this city found stays here", async () => {
  const went: string[] = [];
  const waiting = new Map<string, (found: FoundCity[]) => void>();
  const sheet = sheetOf((q) => new Promise((resolve) => waiting.set(q, resolve)), went);
  sheet.type("zu");
  await vi.waitFor(() => expect(waiting.has("zu")).toBe(true));
  sheet.type("zut");
  await vi.waitFor(() => expect(waiting.has("zut")).toBe(true));
  waiting.get("zut")?.([zutest]);
  await vi.waitFor(() => expect(sheet.rows()).toHaveLength(1));
  waiting.get("zu")?.([chiangmai, zutest]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sheet.rows().map((r) => r.textContent)).toEqual(["zutestpolis.exe.xyz✓"]);
  sheet.submit();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sheet.wrong().hidden).toBe(true);
  expect(went).toEqual([]);
});

test("a city the person lives in stays on the list with how they stand there; one with something new has a dot, and so has the mark", () => {
  const ctx = new Context();
  let news = true;
  const status = mountCityStatus(
    ctx,
    { name: () => "zutest", sigil: () => document.createElement("i") },
    {
      here: () => "did:zu:6",
      role: () => "协调者",
      visiting: () => false,
      waiting: () => false,
      known: () => [
        { did: "did:zu:cm", name: "清迈", role: "居民", member: true, fresh: news },
        { did: "did:zu:dl", name: "大理", role: "参观" },
      ],
      fresh: () => news,
      sigil: () => document.createElement("i"),
      go: () => undefined,
      add: async () => true,
      search: async () => undefined,
      pick: () => undefined,
      forget: () => undefined,
      apply: async () => undefined,
    },
  );
  const word = status.word();
  document.body.append(word);
  expect([word.hidden, word.className, word.getAttribute("aria-label")]).toEqual([false, "city-word dot", "有新消息"]);
  status.open();
  const sheet = [...document.querySelectorAll(".city-sheet")].at(-1) as HTMLDialogElement;
  const items = [...sheet.querySelectorAll(".city-sheet-cities .city-list > li")].slice(1);
  expect(items.map((li) => [li.textContent, li.querySelector(".city-fresh") !== null, li.querySelector(".city-drop") !== null])).toEqual([
    ["清迈居民", true, false],
    ["大理参观×", false, true],
  ]);
  // Seen: the dot goes when the page's cities say so.
  news = false;
  ctx.emit("places/changed");
  expect(word.hidden).toBe(true);
});
