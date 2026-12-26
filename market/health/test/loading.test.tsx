// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act, type ReactNode, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Bar, Placeholder } from "../src/client/bones.tsx";
import { DotMark, ValueWait } from "../src/client/loading/dots.tsx";
import { flyAt, type Grain, gatherAt, grainsOf, gridOf, LEVELS, nightLevel, swell } from "../src/client/loading/motion.ts";
import { spread } from "../src/client/loading/shapes.ts";
import { Failed } from "../src/client/parts.tsx";

const calm = vi.hoisted(() => ({ on: false }));
vi.mock("../src/client/still.ts", () => ({ useCalm: () => calm.on }));

let root: Root;
let box: HTMLDivElement;
let clears = 0;

const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const show = (node: ReactNode) => act(() => root.render(node));
const flying = () => box.querySelectorAll(".h-dots-out").length;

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
  <Placeholder>
    <Bar h={40} />
  </Placeholder>
);

test("a grid keeps every dot inside its slot and stays under the limit", () => {
  const slot = { x: 10, y: 20, w: 300, h: 400 };
  const dots = gridOf([slot, { x: 0, y: 500, w: 4, h: 4 }], 200);
  expect(dots.length).toBeGreaterThan(50);
  expect(dots.length).toBeLessThanOrEqual(200);
  for (const d of dots.slice(0, -1)) {
    expect(d.x).toBeGreaterThanOrEqual(10);
    expect(d.x).toBeLessThanOrEqual(310);
    expect(d.y).toBeGreaterThanOrEqual(20);
    expect(d.y).toBeLessThanOrEqual(420);
  }
});

test("waves stay in range", () => {
  for (let s = 0; s < 12; s += 0.37) {
    expect(swell({ x: 90, y: 40 }, s)).toBeGreaterThanOrEqual(0);
    expect(swell({ x: 90, y: 40 }, s)).toBeLessThanOrEqual(1);
    expect(nightLevel(s / 12, s)).toBeGreaterThanOrEqual(0);
    expect(nightLevel(s / 12, s)).toBeLessThanOrEqual(LEVELS - 1);
  }
});

test("dots rest on a figure, then on the next, and end a flight on their seats", () => {
  const shapes = [[{ x: 10, y: 10 }], [{ x: 100, y: 100 }]];
  const grain: Grain = { turn: 0, lag: 0.5, seat: 0 };
  expect(Math.abs(gatherAt(shapes, grain, 0, 0.5).x - 10)).toBeLessThan(2);
  expect(Math.abs(gatherAt(shapes, grain, 0, 2.8).x - 100)).toBeLessThan(2);
  expect(flyAt({ x: 1, y: 2 }, { x: 50, y: 60 }, grain, 0)).toEqual({ x: 1, y: 2 });
  for (const g of grainsOf(40)) expect(flyAt({ x: 1, y: 2 }, { x: 50, y: 60 }, g, 1)).toEqual({ x: 50, y: 60 });
  expect(spread([{ x: 1, y: 1 }], 3)).toHaveLength(3);
  expect(spread([], 3)).toEqual([]);
});

test("a wait is drawn, and its dots fly off once the data is in", async () => {
  await show(<Waits />);
  await wait(400);
  expect(box.querySelector<HTMLCanvasElement>("canvas.h-dots")?.dataset.on).toBe("");
  await show(<p>ready</p>);
  await wait(60);
  expect(flying()).toBe(1);
  expect(box.textContent).toBe("ready");
  await wait(800);
  expect(flying()).toBe(0);
  const drawn = clears;
  await wait(120);
  expect(clears).toBe(drawn);
});

test("nothing flies after a short wait, a failure, another wait, or a strict remount", async () => {
  await show(<Waits />);
  await wait(60);
  await show(<p>ready</p>);
  await wait(60);
  expect(flying()).toBe(0);

  await show(<Waits />);
  await wait(400);
  await show(<Failed title="No luck" />);
  await wait(60);
  expect(flying()).toBe(0);

  await show(<Waits key="a" />);
  await wait(400);
  await show(<Waits key="b" />);
  await wait(60);
  expect(flying()).toBe(0);

  await show(
    <StrictMode>
      <Waits key="c" />
    </StrictMode>,
  );
  await wait(400);
  expect(flying()).toBe(0);
  expect(box.querySelectorAll("canvas")).toHaveLength(1);
});

test("with reduced motion one still picture is drawn and nothing flies", async () => {
  calm.on = true;
  await show(<Waits />);
  await wait(400);
  expect(clears).toBe(1);
  await show(<p>ready</p>);
  await wait(60);
  expect(flying()).toBe(0);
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
