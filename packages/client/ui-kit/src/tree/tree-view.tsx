// What an app published by someone else draws, drawn with React. Such an app
// runs in an SES compartment (zumind 0132): its code cannot be a React
// component on the page, so it hands the kernel a tree of plain data
// (packages/device view.ts), and this trusted component draws it. dsh has no
// such thing because every dsh plugin runs with a real ctx and registers its
// own components; pol's other apps would too, were they not in compartments.
//
// What may be drawn, and what each element comes to, is the kernel's
// checkView: TreeView takes and refuses the trees the kernel's DOM renderer
// did, and draws the HTML it drew (its tests hold it to what that renderer
// drew, before it was deleted). A redraw is a render with the app's new tree.
// React keeps the elements that are still there, and with them the focus, the
// caret, how far each part is scrolled and where a pager is; the rest is done
// here by hand:
// fields are given the app's value without fighting an input method
// (field.ts), and a pager turns to the page the app asks for (pager.ts).

import { type CheckedElement, type CheckedProp, type CheckedView, checkView, guard, type View } from "@pol/contract/view";
import { createElement, Fragment, type KeyboardEvent, type ReactNode, type SyntheticEvent, useRef } from "react";
import { drawIcon, drawQr, drawSigil } from "../figures.tsx";
import { useField } from "./field.ts";
import { usePager } from "./pager.ts";
import "./kit.css";

export interface TreeViewProps {
  /** What the app drew. */
  readonly view: View;
  /** Told what an app's callback throws or rejects with, so one broken button does not break the page. */
  readonly report: (err: unknown) => void;
  /** Runs once a callback has finished: the shell draws again with the app's new tree. */
  readonly after: () => void;
}

/**
 * Draws an app's tree. A tree the kernel does not draw throws its RenderError as this renders. The tree is checked
 * again on every render, as the DOM renderer checks it on every redraw: relative links are read against the page's
 * address, which moves with the page.
 */
export function TreeView({ view, report, after }: TreeViewProps): ReactNode {
  return draw(checkView(view, document.baseURI), "0", { report, after });
}

interface Callbacks {
  readonly report: (err: unknown) => void;
  readonly after: () => void;
}

const isList = (view: CheckedView): view is readonly CheckedView[] => Array.isArray(view);

/**
 * One child as React elements. A redraw matches what was there by position, as the DOM renderer's redrawInto did;
 * the tag is part of the key, so an element that becomes another one starts afresh, its state with it.
 */
function draw(view: CheckedView, key: string, callbacks: Callbacks): ReactNode {
  if (view === null || typeof view === "string") return view;
  if (isList(view)) return <Fragment key={key}>{drawAll(view, callbacks)}</Fragment>;
  switch (view.kind) {
    case "icon":
      return <Fragment key={`${key}:icon`}>{drawIcon(view)}</Fragment>;
    case "qr":
      return <Fragment key={`${key}:qr`}>{drawQr(view)}</Fragment>;
    case "sigil":
      return <Fragment key={`${key}:sigil`}>{drawSigil(view)}</Fragment>;
    case "element":
      return <TreeElement key={`${key}:${view.tag}`} element={view} report={callbacks.report} after={callbacks.after} />;
  }
}

function drawAll(views: readonly CheckedView[], callbacks: Callbacks): ReactNode[] {
  const nodes: ReactNode[] = [];
  for (let i = 0; i < views.length; i++) nodes.push(draw(views[i] ?? null, String(i), callbacks));
  return nodes;
}

/** Void elements: the DOM renderer appends children to them, which the page never shows; React refuses them. */
const VOID: ReadonlySet<string> = new Set(["input", "hr"]);
/** Where `disabled` is a property of the element; on the others the DOM renderer's assignment draws nothing. */
const DISABLABLE: ReadonlySet<string> = new Set(["button", "input", "select", "textarea", "option"]);
/** Where `value` is the attribute of the same name. On a field it is what the field holds (field.ts); elsewhere it draws nothing. */
const VALUE_ATTRIBUTE: ReadonlySet<string> = new Set(["option", "button", "li"]);

/** The properties of a checked element by name; the kernel gives each at most once. */
type Props = { readonly [P in CheckedProp as P["name"]]?: P["value"] };

function byName(props: readonly CheckedProp[]): Props {
  const by: Record<string, unknown> = {};
  for (const prop of props) by[prop.name] = prop.value;
  return by as Props;
}

function TreeElement({ element, report, after }: { readonly element: CheckedElement } & Callbacks): ReactNode {
  const { tag, pressable } = element;
  const props = byName(element.props);
  const ref = useRef<HTMLElement>(null);
  const field = useField(ref, tag, props.value, props.checked);
  const pager = usePager(ref, props.pager, report, after);

  const attributes: Record<string, unknown> = { ref, ...pager.handlers };
  if (props.class !== undefined) attributes.className = props.class;
  if (props.title !== undefined) attributes.title = props.title;
  if (props.placeholder !== undefined) attributes.placeholder = props.placeholder;
  if (props.href !== undefined) {
    attributes.href = props.href;
    attributes.rel = "noopener noreferrer";
  }
  if (props.type !== undefined) attributes.type = props.type;
  if (props.accept !== undefined) attributes.accept = props.accept;
  // A list item's value is a whole number: the DOM turns other text into one (WebIDL `long`), "abc" into 0.
  if (props.value !== undefined && VALUE_ATTRIBUTE.has(tag))
    attributes.value = tag === "li" ? String(Number(props.value) | 0) : props.value;
  if (props.disabled !== undefined && DISABLABLE.has(tag)) attributes.disabled = props.disabled;
  if (props.vars !== undefined) attributes.style = Object.fromEntries(props.vars);
  if (pressable || props.pager !== undefined) attributes.tabIndex = 0;
  if (pressable) attributes.role = "button";

  if (props.onClick) {
    // The innermost handler takes the click: an app has no event to stop it on, and a button inside a clickable card
    // means the button.
    const click = guard(props.onClick, report, after);
    attributes.onClick = (event: SyntheticEvent) => {
      event.stopPropagation();
      click();
    };
    if (pressable) {
      // Something clickable that is not a button is still reached and pressed from the keyboard.
      attributes.onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        pager.handlers.onKeyDown?.(event);
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        click();
      };
    }
  }
  if (props.onInput) {
    // Typing does not draw again by itself, so a field is not drawn anew under every keystroke; an app whose page
    // follows the text asks to be drawn. While an input method composes (pinyin, kana), the text in the field is not
    // yet what the person means: the app hears it once it is composed.
    const typed = guard(props.onInput, report, () => {});
    const send = (event: SyntheticEvent<HTMLElement>): void => typed(field.heard((event.currentTarget as HTMLInputElement).value));
    attributes.onInput = (event: SyntheticEvent<HTMLElement>) => {
      if (!(event.nativeEvent as InputEvent).isComposing) send(event);
    };
    attributes.onCompositionEnd = (event: SyntheticEvent<HTMLElement>) => {
      field.composing(false);
      send(event);
    };
  }
  if (tag === "input" || tag === "textarea") attributes.onCompositionStart = () => field.composing(true);
  const change = changeHandler(element.props, report, after);
  if (change) attributes.onChange = change;
  // A textarea's text children are the text it starts with: React takes them as its default value, and only as text.
  if (tag === "textarea") {
    const text = textOf(element.children);
    if (text !== "") attributes.defaultValue = text;
    return createElement(tag, attributes);
  }
  if (VOID.has(tag)) return createElement(tag, attributes);
  return createElement(tag, attributes, ...drawAll(element.children, { report, after }));
}

/** What a change does: a checkbox toggled, a file picked; in the order the app gave them, as the DOM renderer listens. */
function changeHandler(
  props: readonly CheckedProp[],
  report: (err: unknown) => void,
  after: () => void,
): ((event: SyntheticEvent<HTMLInputElement>) => void) | undefined {
  const steps: ((input: HTMLInputElement) => void)[] = [];
  for (const prop of props) {
    if (prop.name === "onToggle") {
      const toggled = guard(prop.value, report, after);
      steps.push((input) => toggled(input.checked));
    } else if (prop.name === "onFile") {
      const picked = guard(prop.value, report, after);
      steps.push((input) => {
        const file = input.files?.[0];
        if (!file) return;
        void file.text().then(
          (text) => picked({ name: file.name, size: file.size, text }),
          (err: unknown) => report(err),
        );
        // The same file picked again is a change too.
        input.value = "";
      });
    }
  }
  if (steps.length === 0) return undefined;
  return (event) => {
    for (const step of steps) step(event.currentTarget);
  };
}

/** The text among a textarea's children; an element there is not drawn. */
function textOf(views: readonly CheckedView[]): string {
  let text = "";
  for (const view of views) {
    if (typeof view === "string") text += view;
    else if (isList(view)) text += textOf(view);
  }
  return text;
}
