import { type CheckedElement, type CheckedProp, type CheckedView, checkView, guard, type View } from "@pol/contract/view";
import { domain } from "@pol/locale/words";
import { createElement, Fragment, type KeyboardEvent, type ReactNode, type SyntheticEvent, useRef } from "react";
import { drawIcon, drawQr, drawSigil } from "../figures.tsx";
import { useField } from "./field.ts";
import { usePager } from "./pager.ts";
import "./kit.css";

const tOs = domain("os");
const tShell = domain("pol-shell");

const SERVICE_NOTE = [/^需要本城提供「(.+)」服务。$/, /^Requires the “(.+)” service from this city\.$/];

const sentMark = (child: unknown): string | undefined =>
  child === "未发送" || child === "Not sent"
    ? tShell("Not sent")
    : child === "正在发送" || child === "Sending…"
      ? tShell("Sending…")
      : undefined;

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

interface HomeWidgetsProps extends Callbacks {
  readonly useWidgets: <T>(pick: (items: readonly { readonly key: string; readonly view: View }[]) => T) => T;
  readonly hideEmpty?: boolean;
}

export function HomeWidgets({ useWidgets, report, after, hideEmpty }: HomeWidgetsProps): ReactNode {
  const widgets = useWidgets((list) => list);
  if (hideEmpty && !widgets.length) return null;
  return (
    <section className="widgets">
      <div>
        {widgets.map((widget) => (
          <TreeView key={widget.key} view={widget.view} report={report} after={after} />
        ))}
      </div>
    </section>
  );
}

const isList = (view: CheckedView): view is readonly CheckedView[] => Array.isArray(view);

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

const VOID: ReadonlySet<string> = new Set(["input", "hr"]);
const DISABLABLE: ReadonlySet<string> = new Set(["button", "input", "select", "textarea", "option"]);
const VALUE_ATTRIBUTE: ReadonlySet<string> = new Set(["option", "button", "li"]);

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
  if (props.title !== undefined)
    attributes.title = props.class === "k-back" && (props.title === "返回" || props.title === "Back") ? tOs("Back") : props.title;
  if (props.placeholder !== undefined) attributes.placeholder = props.placeholder;
  if (props.href !== undefined) {
    attributes.href = props.href;
    attributes.rel = "noopener noreferrer";
  }
  if (props.type !== undefined) attributes.type = props.type;
  if (props.accept !== undefined) attributes.accept = props.accept;
  if (props.value !== undefined && VALUE_ATTRIBUTE.has(tag))
    attributes.value = tag === "li" ? String(Number(props.value) | 0) : props.value;
  if (props.disabled !== undefined && DISABLABLE.has(tag)) attributes.disabled = props.disabled;
  if (props.vars !== undefined) attributes.style = Object.fromEntries(props.vars);
  if (pressable || props.pager !== undefined) attributes.tabIndex = 0;
  if (pressable) attributes.role = "button";

  if (props.onClick) {
    const click = guard(props.onClick, report, after);
    attributes.onClick = (event: SyntheticEvent) => {
      event.stopPropagation();
      click();
    };
    if (pressable) {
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
  if (tag === "textarea") {
    const text = textOf(element.children);
    if (text !== "") attributes.defaultValue = text;
    return createElement(tag, attributes);
  }
  if (VOID.has(tag)) return createElement(tag, attributes);
  if (tag === "span" && (props.class === "off" || props.class === "on") && element.children.length === 1) {
    const mark = sentMark(element.children[0]);
    if (mark !== undefined) return createElement(tag, attributes, mark);
  }
  if (tag === "p" && props.class === "k-note warn" && element.children.length === 1 && typeof element.children[0] === "string") {
    const note = element.children[0];
    const m = SERVICE_NOTE.map((re) => re.exec(note)).find((hit) => hit !== null);
    if (m) return createElement(tag, attributes, tShell("Requires the “{service}” service from this city.", { service: tOs(m[1] ?? "") }));
  }
  return createElement(tag, attributes, ...drawAll(element.children, { report, after }));
}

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
        input.value = "";
      });
    }
  }
  if (steps.length === 0) return undefined;
  return (event) => {
    for (const step of steps) step(event.currentTarget);
  };
}

function textOf(views: readonly CheckedView[]): string {
  let text = "";
  for (const view of views) {
    if (typeof view === "string") text += view;
    else if (isList(view)) text += textOf(view);
  }
  return text;
}
