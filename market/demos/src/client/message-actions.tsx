import { Icon } from "@pol/ui-kit/figures";
import { Popover, PopoverAnchor, PopoverContent } from "@pol/ui-kit/popover";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { downloadMessageFile } from "./message-export.ts";
import { copyToClipboardSafe, type DemosProps, type DemosTranslator } from "./shared.ts";
import "./message.css";

const REACTIONS = ["👍", "👎", "❤️", "😂", "🎉"];
const paths = {
  retry: "M3 11a9 9 0 1 1 3 8M3 4v7h7",
  handoff: "M5 17 19 3m-9 0h9v9M4 5v14a2 2 0 0 0 2 2h13",
  reply: "M9 5 3 11l6 6M4 11h8c6 0 8 3 9 8",
  copy: "M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 16a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 1",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
};

function ActionIcon({ name }: { readonly name: keyof typeof paths }): ReactNode {
  return (
    <svg
      className="dm-ctx-svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function UserText({ text }: { readonly text: string }): ReactNode {
  const split = text.indexOf("\n\n");
  if (split < 0 || !text.startsWith("> ")) return <span>{text}</span>;
  const lines = text.slice(0, split).split("\n");
  if (!lines.every((line) => line.startsWith("> "))) return <span>{text}</span>;
  return (
    <>
      <blockquote className="dm-message-quote" dir="auto">
        {lines.map((line) => line.slice(2)).join("\n")}
      </blockquote>
      <span dir="auto">{text.slice(split + 2)}</span>
    </>
  );
}

function nativeMenu(target: EventTarget, root: HTMLElement): boolean {
  if (target instanceof Element && (!root.contains(target) || target.closest("a, textarea, input, select, [contenteditable]"))) return true;
  const selection = root.ownerDocument.getSelection();
  return Boolean(
    selection &&
      !selection.isCollapsed &&
      (root.contains(selection.anchorNode) || root.contains(selection.focusNode) || selection.containsNode(root, true)),
  );
}

export function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const { key } = event;
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key)) return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not([disabled])")];
  const current = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1;
  const delta = key === "ArrowUp" || key === "ArrowLeft" ? -1 : 1;
  const next = key === "Home" ? 0 : key === "End" ? buttons.length - 1 : (current + delta + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

type MessageProps = {
  readonly text: string;
  readonly onReply: (text: string) => void;
  readonly t: DemosTranslator;
  readonly toast: DemosProps["toast"];
  readonly children: ReactNode;
  readonly taskActions?: {
    readonly followUp: boolean;
    readonly disabled: boolean;
    readonly onRetry: () => void;
    readonly onHandoff?: () => void;
  };
} & ({ readonly kind: "user" | "assistant"; readonly fileName?: never } | { readonly kind: "file"; readonly fileName: string });

export function Message({ kind, text, fileName, onReply, taskActions, t, toast, children }: MessageProps): ReactNode {
  const [at, setAt] = useState<DOMRect>();
  const [reaction, setReaction] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const hold = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const held = useRef(false);

  const cancelPress = (): void => {
    clearTimeout(hold.current?.timer);
    hold.current = undefined;
  };
  useEffect(() => () => clearTimeout(hold.current?.timer), []);
  const open = (): void => setAt(trigger.current?.getBoundingClientRect());
  const close = (): void => {
    setAt(undefined);
    trigger.current?.focus({ preventScroll: true });
  };
  const copy = async (value: string): Promise<void> => {
    close();
    if (await copyToClipboardSafe(value)) toast(t("Copied"));
    else toast(t("Couldn’t copy."), true);
  };
  const label = t("Message Actions");

  return (
    <>
      <article
        className="dm-message"
        data-kind={kind}
        onContextMenu={(event) => {
          cancelPress();
          if (nativeMenu(event.target, event.currentTarget)) return;
          event.preventDefault();
          event.stopPropagation();
          if (event.clientX || event.clientY) setAt(new DOMRect(event.clientX, event.clientY));
          else open();
        }}
        onPointerDown={(event) => {
          held.current = false;
          if (event.pointerType !== "touch" || nativeMenu(event.target, event.currentTarget)) return;
          const { clientX, clientY, target, currentTarget } = event;
          cancelPress();
          const timer = setTimeout(() => {
            if (nativeMenu(target, currentTarget)) return;
            held.current = true;
            setAt(new DOMRect(clientX, clientY));
          }, 600);
          hold.current = { x: clientX, y: clientY, timer };
        }}
        onPointerMove={(event) => {
          const start = hold.current;
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancelPress();
        }}
        onPointerUp={cancelPress}
        onPointerCancel={cancelPress}
        onClickCapture={(event) => {
          if (!held.current) return;
          held.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
        <button
          type="button"
          className="dm-message-trigger"
          ref={trigger}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={Boolean(at)}
          onClick={open}
          onKeyDown={(event) => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              open();
            }
          }}
        >
          <Icon name="i-more" />
        </button>
      </article>
      {reaction ? (
        <button type="button" className="dm-message-reaction" aria-label={t("Remove Reaction")} onClick={() => setReaction("")}>
          {reaction}
        </button>
      ) : null}
      {at ? (
        <Popover
          open
          onOpenChange={(next) => {
            if (!next) setAt(undefined);
          }}
        >
          <PopoverAnchor virtualRef={{ current: { getBoundingClientRect: () => at } }} />
          <PopoverContent
            sideOffset={2}
            className="dm-message-menu"
            role="menu"
            aria-label={label}
            onKeyDown={moveFocus}
            onEscapeKeyDown={close}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            {kind !== "user" ? (
              <div className="dm-message-emojis">
                {REACTIONS.map((emoji) => (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    key={emoji}
                    aria-checked={reaction === emoji}
                    onClick={() => {
                      setReaction(reaction === emoji ? "" : emoji);
                      close();
                    }}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              className="dm-dock-menu-item"
              role="menuitem"
              onClick={() => {
                setAt(undefined);
                onReply(text);
              }}
            >
              <ActionIcon name="reply" />
              {t("Reply")}
            </button>
            {kind === "file" ? (
              <button
                type="button"
                className="dm-dock-menu-item"
                role="menuitem"
                onClick={() => {
                  close();
                  if (!downloadMessageFile(fileName, text, "md")) toast(t("Couldn’t download."), true);
                }}
              >
                <ActionIcon name="download" />
                {t("Download Markdown")}
              </button>
            ) : (
              <button type="button" className="dm-dock-menu-item" role="menuitem" onClick={() => void copy(text)}>
                <ActionIcon name="copy" />
                {t("Copy")}
              </button>
            )}
            {kind === "assistant" && taskActions ? (
              <>
                <button
                  type="button"
                  className="dm-dock-menu-item"
                  role="menuitem"
                  disabled={taskActions.disabled}
                  onClick={() => {
                    close();
                    taskActions.onRetry();
                  }}
                >
                  <ActionIcon name={taskActions.followUp ? "reply" : "retry"} />
                  {taskActions.followUp ? t("Follow Up") : t("Retry")}
                </button>
                {taskActions.onHandoff ? (
                  <button
                    type="button"
                    className="dm-dock-menu-item"
                    role="menuitem"
                    onClick={() => {
                      close();
                      taskActions.onHandoff?.();
                    }}
                  >
                    <ActionIcon name="handoff" />
                    {t("Handoff")}
                  </button>
                ) : null}
              </>
            ) : null}
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
}
