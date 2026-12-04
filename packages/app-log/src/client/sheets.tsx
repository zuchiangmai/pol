import { sentence } from "@pol/locale/said";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { type ReactNode, useRef, useState } from "react";
import type { LogExportKind } from "../model.ts";
import type { Dump, LogProps } from "./face.ts";

type T = LogProps["t"];

/** One record on a sheet: which one (its CID's end, or its place in the file when it is not a record), its type when known, and why. */
export interface Line {
  readonly id: string;
  readonly why: string;
  readonly type?: string;
  readonly index?: number;
}

/** What an item of the menu does: an export, the sheet to paste into, or handing records over in person. */
export type Choice = LogExportKind | "paste" | "give" | "take";

/** The sheet with what is used less often: the two exports, the two imports, and handing records over in person. */
export function MenuSheet({
  onClose,
  choose,
  pick,
  t,
}: {
  readonly onClose: () => void;
  readonly choose: (choice: Choice) => void;
  readonly pick: (file: File) => void;
  readonly t: T;
}): ReactNode {
  const item = (choice: Choice, label: string): ReactNode => (
    <li>
      <button type="button" className="lg-menu-item" data-m={choice} onClick={() => choose(choice)}>
        {label}
      </button>
    </li>
  );
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("记录", { $ctx: "Title: menu for exporting and importing records" })}
      closeLabel={t("关闭")}
      closable={false}
    >
      <ul className="lg-menu">
        {item("mine", t("导出本人签名的记录"))}
        {item("all", t("导出全部"))}
        <li>
          <label className="lg-menu-item">
            {t("导入文件")}
            <input
              type="file"
              accept=".json,application/json"
              hidden
              data-file
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                if (file) pick(file);
              }}
            />
          </label>
        </li>
        {item("paste", t("粘贴导入"))}
        {item("give", t("当面发送"))}
        {item("take", t("当面接收"))}
      </ul>
    </Sheet>
  );
}

/** The text pasted to be read as a file; what goes wrong reading it is said on the sheet, which stays open. */
export function PasteSheet({
  onClose,
  take,
  t,
}: {
  readonly onClose: () => void;
  readonly take: (text: string) => Promise<string | undefined>;
  readonly t: T;
}): ReactNode {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const yes = async (): Promise<void> => {
    setError(await take(text));
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("粘贴导入")}
      closeLabel={t("取消")}
      closable={false}
      {...(error === undefined ? {} : { error })}
      actions={
        <div className="lg-sheet-acts">
          <Button variant="primary" data-yes onClick={() => void yes()}>
            {t("导入")}
          </Button>
          <Button variant="ghost" data-close onClick={onClose}>
            {t("取消")}
          </Button>
        </div>
      }
    >
      <Textarea
        rows={8}
        spellCheck={false}
        aria-label={t("记录", { $ctx: "Input field: pasted records" })}
        value={text}
        onChange={(e) => setText(e.currentTarget.value)}
      />
    </Sheet>
  );
}

/** The records that did not pass, or were not kept, each with why. */
export function LinesSheet({
  title,
  lines,
  onClose,
  t,
}: {
  readonly title: string;
  readonly lines: readonly Line[];
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      closeLabel={t("关闭")}
      closable={false}
      actions={
        <div className="lg-sheet-acts">
          <Button variant="ghost" data-close onClick={onClose}>
            {t("关闭")}
          </Button>
        </div>
      }
    >
      <ul className="lg-lines">
        {lines.map((r) => (
          <li key={r.index ?? r.id}>
            <span className="lg-id">{r.id ? r.id.slice(-8) : `#${(r.index ?? 0) + 1}`}</span> {r.type ? `${r.type} · ` : ""}
            {sentence("log", r.why)}
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

/** A file the page may not download (it is in a frame), shown to copy (its words are the shared ones). */
export function CopySheet({
  dump,
  onClose,
  copy,
  toast,
  t,
}: {
  readonly dump: Dump;
  readonly onClose: () => void;
  readonly copy: (text: string) => Promise<boolean>;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const pre = useRef<HTMLPreElement>(null);
  const take = async (): Promise<void> => {
    if (await copy(dump.text)) return toast(t("已复制"));
    const node = pre.current;
    const selection = globalThis.getSelection?.();
    if (node && selection) {
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    toast(t("已选中，请手动复制"));
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={dump.name}
      closeLabel={t("关闭")}
      closable={false}
      actions={
        <div className="lg-sheet-acts">
          <Button variant="primary" data-copy onClick={() => void take()}>
            {t("复制")}
          </Button>
          <Button variant="ghost" data-close onClick={onClose}>
            {t("关闭")}
          </Button>
        </div>
      }
    >
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a long text that scrolls is reached by keyboard */}
      <pre ref={pre} className="lg-dump" tabIndex={0}>
        {dump.text}
      </pre>
    </Sheet>
  );
}
