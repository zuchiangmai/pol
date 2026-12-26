import type { GreetingKind, Morning } from "./greeting-when.ts";

export type Block = "hello" | "side" | "night" | "room" | "folded" | "first" | "loading" | "data";

export function planOf({
  attention,
  greeting,
  morning,
  slept,
  asks,
}: {
  attention: boolean;
  greeting: GreetingKind;
  morning: Morning;
  slept: boolean | null;
  asks: boolean;
}): Block[] {
  const late = greeting === "morning" && morning === "wait";
  const side: Block[] = asks ? ["side"] : [];
  const blocks: Block[] =
    slept === null
      ? greeting === "morning" || greeting === null
        ? ["hello", "loading", "room"]
        : ["hello", "room", "loading"]
      : slept && !late && (greeting === "morning" || greeting === null)
        ? [...side, "night", "room"]
        : ["hello", ...side, "room", "folded", ...(slept || greeting === "morning" ? [] : (["first"] as const))];
  return [...(attention ? (["room", ...blocks.filter((b) => b !== "room")] as const) : blocks), "data"];
}
