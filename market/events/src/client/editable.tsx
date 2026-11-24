/* 行内编辑（V0.2 lib/ui.js 的 bindEdit）：点了就改，停手 0.7 秒或离开就存，不需要保存按钮。回车收起（multi 的除外），贴进来的只要字。
   onSave(新的字) 给回 false 是没存上，给回一句话就把那句话挂在旁边（data-flag），过一会儿收起。
   字由这一格自己管（打着字时 React 不重画它）：外面换了值、这一格又没在打字，才换成新的值 */
import { createElement, type FormEvent, type KeyboardEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";

type Saved = boolean | string;

export function Editable({
  as = "span",
  value,
  onSave,
  ph = "",
  max = 0,
  multi = false,
  className,
  t,
}: {
  readonly t: (src: string) => string;
  readonly as?: string;
  readonly value: string;
  readonly onSave: (value: string) => Promise<Saved> | Saved;
  readonly ph?: string;
  readonly max?: number;
  readonly multi?: boolean;
  readonly className?: string | undefined;
}): ReactNode {
  const ref = useRef<HTMLElement>(null);
  /* 存上的值；存着的时候又来一次，存完再看要不要再存 */
  const saved = useRef(value);
  const saving = useRef(false);
  const again = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [flag, setFlag] = useState<{ readonly text: string; readonly bad: boolean } | null>(null);
  const flagTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const save = useRef(onSave);
  save.current = onSave;

  const initValue = useRef(value);
  useLayoutEffect(() => {
    const n = ref.current;
    if (!n) return;
    n.textContent = initValue.current;
    n.contentEditable = "plaintext-only";
    if (!n.isContentEditable) n.contentEditable = "true";
    n.spellcheck = false;
    return () => {
      clearTimeout(timer.current);
      clearTimeout(flagTimer.current);
    };
  }, []);
  useLayoutEffect(() => {
    const n = ref.current;
    if (n && n.ownerDocument.activeElement !== n && saved.current !== value) {
      n.textContent = value;
      saved.current = value;
    }
  }, [value]);

  const text = (): string => (ref.current?.textContent ?? "").replace(/ /g, " ").trim();
  const said = (t: string, bad: boolean): void => {
    setFlag({ text: t, bad });
    clearTimeout(flagTimer.current);
    flagTimer.current = setTimeout(() => setFlag(null), 1400);
  };
  const commit = async (): Promise<void> => {
    clearTimeout(timer.current);
    const n = ref.current;
    if (!n?.isConnected) return;
    if (saving.current) {
      again.current = true;
      return;
    }
    const v = text();
    if (!v) n.textContent = "";
    if (v === saved.current) return;
    saving.current = true;
    let r: Saved;
    try {
      r = await save.current(v);
    } catch (err) {
      r = err instanceof Error ? err.message : false;
    } finally {
      saving.current = false;
    }
    const ok = r !== false && typeof r !== "string";
    if (ok) saved.current = v;
    said(ok ? t("已保存") : typeof r === "string" ? r : t("保存失败"), !ok);
    if (again.current) {
      again.current = false;
      if (n.isConnected && text() !== v) await commit();
    }
  };
  const onInput = (e: FormEvent<HTMLElement>): void => {
    const n = e.currentTarget;
    if (max && (n.textContent ?? "").length > max) {
      n.textContent = (n.textContent ?? "").slice(0, max);
      const sel = n.ownerDocument.getSelection();
      sel?.selectAllChildren(n);
      sel?.collapseToEnd();
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void commit(), 700);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key === "Enter" && !multi) {
      e.preventDefault();
      e.currentTarget.blur();
    }
    e.stopPropagation();
  };
  return createElement(as, {
    ref,
    className: flag?.bad ? (className ? `${className} bad` : "bad") : className,
    "data-edit": "v",
    "data-ph": ph,
    ...(max ? { "data-max": max } : {}),
    ...(multi ? { "data-multi": "" } : {}),
    ...(flag?.text ? { "data-flag": flag.text } : {}),
    onInput,
    onBlur: () => void commit(),
    onKeyDown,
    onPaste: (e: { preventDefault(): void; clipboardData: DataTransfer; currentTarget: HTMLElement }) => {
      e.preventDefault();
      const plain = (e.clipboardData.getData("text/plain") || "").replace(multi ? /$^/ : /\s*\n\s*/g, " ");
      e.currentTarget.ownerDocument.execCommand("insertText", false, plain);
    },
  });
}
