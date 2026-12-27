// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Bar, BoneCard, BoneRows, Placeholder, ValueWait } from "../src/client/bones.tsx";
import { BoneNight, DotMark } from "../src/client/loading/dots.tsx";
import { type Grain, gatherAt, LEVELS, nightLevel } from "../src/client/loading/motion.ts";
import { spread } from "../src/client/loading/shapes.ts";

const calm = vi.hoisted(() => ({ on: false }));
vi.mock("../src/client/still.ts", () => ({ useCalm: () => calm.on }));

let root: Root;
let box: HTMLDivElement;
let clears = 0;

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const show = (node: ReactNode) => act(() => root.render(node));

const pen = (): object => {
  const kept: Record<PropertyKey, unknown> = {
    clearRect: () => {
      clears++;
    },
  };
  return new Proxy(kept, { get: (o, k) => o[k] ?? (() => undefined), set: (o, k, v) => Reflect.set(o, k, v) });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Path2D", class {});
  calm.on = false;
  clears = 0;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const low = !!this.closest(".h-bone-row");
    return new DOMRect(0, low ? 300 : 0, 300, this.tagName === "I" ? 12 : low ? 54 : 200);
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 300 });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 80 });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => pen() as never);
});

afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
});

const Waits = () => (
  <Placeholder shape="heart">
    <BoneCard h={200} />
    <BoneRows n={2} />
  </Placeholder>
);

test("the drawn night stays on its four levels", () => {
  for (let s = 0; s < 12; s += 0.37) {
    expect(nightLevel(s / 12, s)).toBeGreaterThanOrEqual(0);
    expect(nightLevel(s / 12, s)).toBeLessThanOrEqual(LEVELS - 1);
  }
});

test("only the top card is drawn, and cards without a figure keep their plain bars", async () => {
  await show(<Waits />);
  await wait(60);
  expect(box.querySelectorAll("canvas")).toHaveLength(1);
  expect(box.querySelectorAll(".h-bone-in i[data-under]")).toHaveLength(3);
  expect(box.querySelectorAll(".h-bone-row i")).toHaveLength(4);
  expect(box.querySelectorAll(".h-bone-row i[data-under]")).toHaveLength(0);

  await show(
    <Placeholder key="plain">
      <Bar h={40} />
    </Placeholder>,
  );
  expect(box.querySelector("canvas")).toBeNull();
  expect(box.querySelectorAll("i")).toHaveLength(1);

  await show(
    <Placeholder key="night">
      <BoneNight h={300} />
      <BoneRows n={2} />
    </Placeholder>,
  );
  expect(box.querySelectorAll("canvas")).toHaveLength(1);
  expect(box.querySelector(".h-bone-night > canvas")).not.toBeNull();
});

test("dots rest on a figure, then on the next", () => {
  const shapes = [[{ x: 10, y: 10 }], [{ x: 100, y: 100 }]];
  const grain: Grain = { turn: 0, lag: 0.5, tone: 0 };
  expect(Math.abs(gatherAt(shapes, grain, 0, 0.5).x - 10)).toBeLessThan(2);
  expect(Math.abs(gatherAt(shapes, grain, 0, 2.8).x - 100)).toBeLessThan(2);
  expect(spread([{ x: 1, y: 1 }], 3)).toHaveLength(3);
  expect(spread([], 3)).toEqual([]);
});

test("a wait is drawn, and its dots are gone the moment the data is in", async () => {
  await show(<Waits />);
  await wait(400);
  expect(box.querySelector<HTMLCanvasElement>("canvas.h-dots")?.dataset.on).toBe("");
  await show(<p>ready</p>);
  expect(document.querySelector("canvas")).toBeNull();
  expect(box.textContent).toBe("ready");
  const drawn = clears;
  await wait(120);
  expect(document.querySelector("canvas")).toBeNull();
  expect(clears).toBe(drawn);
});

test("with reduced motion one still picture is drawn", async () => {
  calm.on = true;
  await show(<Waits />);
  await wait(400);
  expect(clears).toBe(1);
});

test("without a canvas the plain placeholder stays", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  await show(<Waits />);
  await wait(60);
  expect(box.querySelector<HTMLCanvasElement>("canvas")?.dataset.on).toBeUndefined();
  expect(box.querySelector("i")).not.toBeNull();
});

test("a picture that cannot be drawn gives the plain placeholder back and leaves the others running", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  let first = true;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
    const broken = first;
    first = false;
    const g = pen();
    return (broken ? new Proxy(g, { get: (o, k) => (k === "beginPath" ? undefined : Reflect.get(o, k)) }) : g) as never;
  });
  await show(
    <>
      <Waits />
      <Waits />
    </>,
  );
  await wait(120);
  expect([...box.querySelectorAll<HTMLCanvasElement>("canvas")].map((c) => c.dataset.on)).toEqual([undefined, ""]);
});

test("a value says it is loading and a mark stays silent", async () => {
  await applyLanguages(["en"]);
  await show(
    <>
      <ValueWait />
      <DotMark />
    </>,
  );
  expect(box.textContent).toBe("Loading…");
  expect(box.querySelector(".h-dot-mark")?.getAttribute("aria-hidden")).toBe("true");
});
