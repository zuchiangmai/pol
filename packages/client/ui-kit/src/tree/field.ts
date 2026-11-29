import { type RefObject, useLayoutEffect, useRef } from "react";

interface Field {
  heard(text: string): string;
  composing(on: boolean): void;
}

type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const FIELDS: ReadonlySet<string> = new Set(["input", "textarea", "select"]);

export function useField(ref: RefObject<HTMLElement | null>, tag: string, value: string | undefined, checked: boolean | undefined): Field {
  const held = useRef<string | undefined>(undefined);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (!FIELDS.has(tag) || !ref.current) return;
    const node = ref.current as FieldElement;
    if (checked !== undefined && tag === "input" && (node as HTMLInputElement).checked !== checked) {
      (node as HTMLInputElement).checked = checked;
    }
    if (value === undefined) return;
    if (composing.current && value === held.current) return;
    held.current = value;
    if (node.value === value) return;
    const caret = node.ownerDocument.activeElement === node && tag !== "select" ? caretOf(node as HTMLInputElement) : undefined;
    node.value = value;
    if (caret) (node as HTMLInputElement).setSelectionRange(caret[0], caret[1]);
  });
  return {
    heard(text) {
      held.current = text;
      return text;
    },
    composing(on) {
      composing.current = on;
    },
  };
}

function caretOf(field: HTMLInputElement | HTMLTextAreaElement): [number, number] | undefined {
  try {
    const { selectionStart, selectionEnd } = field;
    return selectionStart === null || selectionEnd === null ? undefined : [selectionStart, selectionEnd];
  } catch {
    return undefined;
  }
}
