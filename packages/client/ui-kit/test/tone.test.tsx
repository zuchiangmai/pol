// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AlertDialog } from "../src/alert-dialog.tsx";
import { Combobox } from "../src/combobox.tsx";
import { DatePicker } from "../src/date-picker.tsx";
import { Menu } from "../src/menu.tsx";
import { Popover, PopoverContent } from "../src/popover.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../src/select.tsx";
import { Sheet } from "../src/sheet.tsx";
import { TimePicker } from "../src/time-picker.tsx";
import { type Tone, toneClass } from "../src/tone.ts";
import { ZonePicker } from "../src/zone-picker.tsx";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const tick = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 30)));

async function mount(node: ReactNode): Promise<void> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(node));
  await tick();
}

async function click(selector: string): Promise<void> {
  const el = document.querySelector<HTMLElement>(selector);
  expect(el, selector).not.toBeNull();
  act(() => el?.click());
  await tick();
}

const OVERLAYS: readonly [string, string, (tone: Tone | undefined) => ReactNode, string?][] = [
  ["a sheet", ".ui-sheet", (tone) => <Sheet open onOpenChange={() => {}} title="T" closeLabel="Close" tone={tone} />],
  [
    "an alert dialog",
    ".ui-alert",
    (tone) => <AlertDialog open onOpenChange={() => {}} title="T" actionLabel="Go" cancelLabel="Keep" onAction={() => {}} tone={tone} />,
  ],
  [
    "a menu",
    ".ui-menu",
    (tone) => (
      <Menu
        defaultOpen
        modal={false}
        tone={tone}
        trigger={<button type="button">row</button>}
        items={[{ label: "One", onSelect: () => {} }]}
      />
    ),
  ],
  [
    "a popover",
    ".ui-popover",
    (tone) => (
      <Popover open>
        <PopoverContent tone={tone}>in</PopoverContent>
      </Popover>
    ),
  ],
  [
    "a select list",
    ".ui-select-content",
    (tone) => (
      <Select open value="a">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent tone={tone}>
          <SelectItem value="a">A</SelectItem>
        </SelectContent>
      </Select>
    ),
  ],
  [
    "a combobox",
    ".ui-combo",
    (tone) => (
      <Combobox
        open
        onOpenChange={() => {}}
        trigger={<button type="button">pick</button>}
        label="L"
        text=""
        onTextChange={() => {}}
        groups={[{ items: [{ value: "a", label: "A" }] }]}
        onPick={() => {}}
        tone={tone}
      />
    ),
  ],
  ["a date picker", ".ui-datepop", (tone) => <DatePicker value="2026-12-01" onChange={() => {}} tone={tone} />, ".ui-datebox"],
  ["a time picker", ".ui-timepop", (tone) => <TimePicker value="10:00" onChange={() => {}} tone={tone} />, ".ui-timebox"],
  [
    "a zone picker",
    ".ui-zonepop",
    (tone) => <ZonePicker value="Asia/Singapore" onChange={() => {}} label="Zone" tone={tone} />,
    ".ui-zone",
  ],
];

describe("an app lays a tone over ui-kit's portaled surfaces", () => {
  test.each(OVERLAYS)("%s wears the tone it is given", async (_, surface, draw, opener) => {
    await mount(draw("warm"));
    if (opener) await click(opener);
    const box = document.querySelector(surface);
    expect(box, surface).not.toBeNull();
    expect(box?.classList.contains(toneClass("warm"))).toBe(true);
  });

  test.each(OVERLAYS)("%s wears no tone when none is given", async (_, surface, draw, opener) => {
    await mount(draw(undefined));
    if (opener) await click(opener);
    const box = document.querySelector(surface);
    expect(box, surface).not.toBeNull();
    expect([...(box?.classList ?? [])].filter((c) => c.startsWith("ui-tone"))).toEqual([]);
  });
});

describe("the warm tone's palette", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/tone.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: (m[1] ?? "").trim(), body: m[2] ?? "" }));
  const at = (selector: string) => blocks.find((b) => b.selector === selector)?.body ?? "";
  const SURFACE = [
    "--ui-bg",
    "--ui-raised",
    "--ui-ink",
    "--ui-muted",
    "--ui-line",
    "--ui-soft",
    "--ui-soft-ink",
    "--ui-accent",
    "--ui-on-accent",
    "--ui-focus",
    "--ui-hover",
  ];
  const WORKSHOP = ["--bg", "--raised", "--ink", "--muted", "--line", "--soft", "--soft-ink", "--accent", "--on-accent"];

  test("points the city's and the workshop's variables at warm colours inside the toned box only", () => {
    const light = at(".ui-tone-warm");
    for (const name of [...SURFACE, ...WORKSHOP]) expect(light, name).toMatch(new RegExp(`(^|[;\\s])${name}\\s*:`));
    expect(light).toContain("--ui-accent: oklch(0.565 0.1375 39.0427)");
    expect(blocks.every((b) => b.selector.split(",").every((s) => s.includes(".ui-tone-warm")) || b.selector.startsWith("@"))).toBe(true);
  });

  test("turns dark with the city, chosen or from the system", () => {
    expect(at(':root[data-theme="dark"] .ui-tone-warm')).toContain("--ui-bg: oklch(0.2679 0.0036 106.6427)");
    expect(css).toMatch(
      /@media \(prefers-color-scheme: dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\) \.ui-tone-warm\s*\{[^}]*--ui-bg: oklch\(0\.2679 0\.0036 106\.6427\)/,
    );
  });
});
