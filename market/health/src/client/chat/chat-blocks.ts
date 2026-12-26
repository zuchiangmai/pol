import type { Block } from "./chat-flow.ts";

export interface Msg {
  uid: string;
  role: "user" | "assistant";
  blocks: Block[];
}

export const parse = (s: string): Block[] => {
  try {
    const v: unknown = JSON.parse(s);
    return Array.isArray(v) ? (v as Block[]) : [];
  } catch {
    return [];
  }
};

export const keyed = <T>(list: readonly T[]): [string, T][] => list.map((v, i) => [String(i), v]);

export type Of<K extends Block["type"]> = Extract<Block, { type: K }>;

export const find = <K extends Block["type"]>(blocks: readonly Block[], type: K): Of<K> | undefined =>
  blocks.find((b): b is Of<K> => b.type === type);

export const textOf = (m: Msg): string => find(m.blocks, "text")?.text ?? "";
export const askedText = (m: Msg): string => {
  const data = find(m.blocks, "data");
  return data ? `${textOf(m)}\n\n${data.text}` : textOf(m);
};

export const quiet = (m: Msg): boolean =>
  m.blocks.length > 0 && m.blocks.every((b) => b.type === "report_done" || b.type === "records_done");
