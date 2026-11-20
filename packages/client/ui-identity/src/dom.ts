// The small DOM helper the identity pages are written with: the same shape as
// main.ts's own `h`, which that file does not export.

export type Child = Node | string | false | undefined | null;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** The message of a thrown value, for a line on the page. */
export const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
