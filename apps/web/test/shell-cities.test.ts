// @vitest-environment happy-dom
//
// The cities the city's sheet lists to switch to (shell/cities.ts and the
// sheet in city-status.ts): an address a person types read as a site, the
// sites this device remembers (newest first, never this one, at most twenty),
// the site a person came from, and the sheet that lists this city with how the
// person stands in it, the others, and a visitor's 申请加入.

import { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { mountCityStatus } from "../src/city-status.ts";
import { cameFrom, cityAtSite, forgetCity, type KnownCity, knownCities, originOf, rememberCity, switchTo } from "../src/shell/cities.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

function memory(): Pick<Storage, "getItem" | "setItem"> {
  const kept = new Map<string, string>();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) };
}

const HERE = "https://polis.exe.xyz";
const city = (origin: string, name = new URL(origin).host): KnownCity => ({ origin, did: `did:zu:${name.length}`, name });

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
  const answer = (body: unknown, ok = true) => (async () => ({ ok, json: async () => body })) as unknown as typeof fetch;
  expect(await cityAtSite("https://a.example", answer({ did: "did:zu:a", name: "A 城" }))).toEqual({
    origin: "https://a.example",
    did: "did:zu:a",
    name: "A 城",
  });
  expect((await cityAtSite("https://b.example", answer({ did: "did:zu:b", name: "" })))?.name).toBe("b.example");
  expect(await cityAtSite("https://c.example", answer({ name: "no did" }))).toBeUndefined();
  expect(await cityAtSite("https://d.example", answer({}, false))).toBeUndefined();
  const down = (async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
  expect(await cityAtSite("https://e.example", down)).toBeUndefined();
});

test("the sheet lists this city with how the person stands in it, the others to switch to, and a visitor's 申请加入", async () => {
  // happy-dom has no <dialog> methods of its own.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  const went: string[] = [];
  let visiting = true;
  const others = [city("https://zuchiangmai.com", "Zuzalu ChiangMai")];
  const status = mountCityStatus(
    new Context(),
    { name: () => "zutest", sigil: () => document.createElement("i") },
    {
      role: () => (visiting ? "参观" : "协调者"),
      visiting: () => visiting,
      known: () => others,
      sigil: () => document.createElement("i"),
      go: (origin) => went.push(`go ${origin}`),
      add: async (address) => {
        went.push(`add ${address}`);
        return address === "zuchiangmai.com";
      },
      forget: (origin) => went.push(`forget ${origin}`),
      apply: () => went.push("apply"),
    },
  );
  status.open();
  const sheet = document.querySelector(".city-sheet") as HTMLDialogElement;
  const rows = () => [...sheet.querySelectorAll(".city-pick")].map((r) => r.textContent);
  expect(sheet.querySelector("h2")?.textContent).toBe("城");
  // With the city in reach and nothing waiting, the sheet says nothing about the link.
  expect(sheet.querySelector(".city-sheet-note")).toBeNull();
  expect(sheet.textContent).not.toMatch(/连|对齐|送出/);
  expect(rows()).toEqual(["zutest参观✓", "Zuzalu ChiangMaizuchiangmai.com"]);
  // A visitor's one main action is asking to join; 确定 is then the plain one.
  const buttons = [...sheet.querySelectorAll(".city-sheet-ok")];
  expect(buttons.map((b) => [b.textContent, b.classList.contains("plain")])).toEqual([
    ["申请加入", false],
    ["确定", true],
  ]);
  (buttons[0] as HTMLButtonElement).click();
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
  expect(went).toEqual(["apply", "go https://zuchiangmai.com", "add example.com", "forget https://zuchiangmai.com"]);
  // A coordinator here has no 申请加入.
  visiting = false;
  status.open();
  expect([...sheet.querySelectorAll(".city-sheet-ok")].map((b) => b.textContent)).toEqual(["确定"]);
  expect(rows()[0]).toBe("zutest协调者✓");
});
