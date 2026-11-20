// What a field in an app's tree holds. The tree carries the field's `value`
// (and a checkbox's `checked`) every time it is drawn. The DOM renderer puts
// it into a new element on each redraw; React keeps the element, so the value
// is put in here, after each render, and only as a property, as the DOM
// renderer does: React's own controlled fields would also set the attribute,
// and would put their value back under an input method's composition.
//
// A field is given the app's value whenever the two differ: the app changed
// it (cleared a draft once it was sent), or did not take what was typed. The
// one exception is a composition in progress: the field is then ahead of the
// app, which has heard what was typed before it began and hears the rest once
// it ends, so a redraw that brings that same text leaves the field alone.

import { type RefObject, useLayoutEffect, useRef } from "react";

export interface Field {
  /** The person's text, as the app is about to hear it. Returns it. */
  heard(text: string): string;
  /** An input method begins or ends a composition. */
  composing(on: boolean): void;
}

type FieldElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const FIELDS: ReadonlySet<string> = new Set(["input", "textarea", "select"]);

export function useField(ref: RefObject<HTMLElement | null>, tag: string, value: string | undefined, checked: boolean | undefined): Field {
  /** What the app holds, as far as the field knows: what it last heard, or the value it last gave. */
  const held = useRef<string | undefined>(undefined);
  const composing = useRef(false);
  // A select's options are in place by now: their effects run before their parent's.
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

/** The selection in a field, where the field has one (a checkbox does not). */
function caretOf(field: HTMLInputElement | HTMLTextAreaElement): [number, number] | undefined {
  try {
    const { selectionStart, selectionEnd } = field;
    return selectionStart === null || selectionEnd === null ? undefined : [selectionStart, selectionEnd];
  } catch {
    return undefined;
  }
}
