import { useEffect, useMemo, useRef, useState } from "react";
import { type LinkGate, linkGate, type Node, render } from "../lib/ai/render.ts";
import { splitStable, tailView } from "../lib/ai/stream-md.ts";
import type { Cite } from "../lib/ai/tools.ts";
import { CITE } from "./chat-flow.ts";

const cutAt = (s: string, n: number): number => {
  const c = s.charCodeAt(n - 1);
  return c >= 0xd800 && c <= 0xdbff ? n + 1 : n;
};

export function usePaced(target: string): string {
  const [shown, setShown] = useState(target);
  const at = useRef(target);
  useEffect(() => {
    if (!target.startsWith(at.current) || typeof requestAnimationFrame === "undefined" || document.hidden) {
      at.current = target;
      setShown(target);
      return;
    }
    let frame = 0;
    let last = 0;
    const step = (now: number) => {
      const dt = last ? Math.min(now - last, 100) : 16;
      last = now;
      const left = target.length - at.current.length;
      if (left <= 0) return;
      const n = document.hidden ? left : Math.max(1, Math.ceil((left * dt) / 200));
      at.current = target.slice(0, cutAt(target, at.current.length + n));
      setShown(at.current);
      if (at.current.length < target.length) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

export const gateOf = (asked: string, cites: Iterable<Cite>): LinkGate =>
  linkGate([asked, ...[...cites].map((c) => (c.kind === "lib" ? c.text : ""))]);

export function useStreamed(
  text: string,
  cites: ReadonlyMap<string, Cite> | undefined,
  asked: string,
): { nodes: Node[]; cites: Record<string, Cite> } {
  const size = cites?.size ?? 0;
  const ids = useMemo(() => new Set(size && cites ? cites.keys() : []), [cites, size]);
  const gate = useMemo(() => gateOf(asked, size && cites ? cites.values() : []), [asked, cites, size]);
  const { stable, tail } = splitStable(text);
  const done = useMemo(() => render(stable, ids, gate), [stable, ids, gate]);
  const drawn = [...done, ...render(tailView(tail), ids, gate)];
  const nodes: Node[] = drawn.length || !text ? drawn : [{ k: "p", inl: [] }];
  const used: Record<string, Cite> = {};
  for (const m of text.matchAll(CITE)) {
    const c = cites?.get(m[1] as string);
    if (c) used[m[1] as string] = c;
  }
  return { nodes, cites: used };
}
