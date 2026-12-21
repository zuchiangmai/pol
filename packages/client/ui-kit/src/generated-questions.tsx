import type { QuestionStep } from "@pol/app-kit";
import { useId, useLayoutEffect, useRef, useState } from "react";

export interface QuestionDraft {
  readonly index: number;
  readonly answers: readonly { option?: string; custom: string }[];
}

interface Props {
  readonly initial?: QuestionDraft | undefined;
  readonly onDraft?: (draft: QuestionDraft) => void;
  readonly steps: readonly QuestionStep[];
  readonly disabled?: boolean;
  readonly submit: (answers: readonly string[]) => Promise<boolean>;
  readonly t: (text: string) => string;
}

export function GeneratedQuestions({ steps, disabled, submit, t, initial, onDraft }: Props) {
  const [{ index, answers }, setDraft] = useState<QuestionDraft>(() =>
    initial && initial.answers.length === steps.length && steps[initial.index]
      ? initial
      : { index: 0, answers: steps.map(() => ({ custom: "" })) },
  );
  const [state, setState] = useState<"idle" | "saving" | "failed" | "sent">("idle");
  const lock = useRef(false);
  const forward = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(index);
  const id = useId();
  useLayoutEffect(() => {
    if (previous.current !== index) heading.current?.focus({ preventScroll: true });
    previous.current = index;
  }, [index]);
  const step = steps[index];
  const current = answers[index];
  if (!step || !current) return null;
  const last = index === steps.length - 1;
  const busy = disabled || state === "saving" || state === "sent";
  function update(nextIndex: number, value?: { option?: string; custom: string }) {
    const draft = { index: nextIndex, answers: value ? answers.map((entry, i) => (i === index ? value : entry)) : answers };
    setState("idle");
    setDraft(draft);
    onDraft?.(draft);
  }
  async function next() {
    if (busy || lock.current) return;
    const values = answers.map((a) => a.option ?? a.custom.trim());
    if (!values[index]) return;
    if (!last) {
      update(index + 1);
      return;
    }
    if (!values.every(Boolean)) return;
    lock.current = true;
    setState("saving");
    let sent = false;
    try {
      sent = await submit(values);
    } catch {
      sent = false;
    }
    lock.current = sent;
    setState(sent ? "sent" : "failed");
  }
  return (
    <div className="ui-questions" data-state={state} aria-busy={state === "saving"}>
      <h4 id={id} ref={heading} tabIndex={-1} dir="auto">
        {step.prompt}
      </h4>
      <fieldset key={index} aria-labelledby={id} className="ui-questions-list">
        {step.options.map((option, i) => (
          <button
            key={option}
            type="button"
            disabled={busy}
            aria-pressed={current.option === option}
            onClick={(e) => {
              if (e.detail > 1 || lock.current) return;
              update(last ? index : index + 1, { option, custom: current.custom });
            }}
          >
            <span aria-hidden="true">{current.option === option ? "✓" : String.fromCharCode(65 + i)}</span>
            <bdi>{option}</bdi>
          </button>
        ))}
        <input
          type="text"
          dir="auto"
          disabled={busy}
          maxLength={300}
          aria-label={t("Your answer")}
          placeholder={t("Your answer")}
          autoComplete="off"
          value={current.option ? "" : current.custom}
          onChange={(e) => update(index, { custom: e.currentTarget.value.replace(/[\u2028\u2029]/gu, " ") })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              if (!last) void next();
              else forward.current?.focus();
            }
          }}
        />
      </fieldset>
      <div className="ui-gen-actions">
        <span dir="ltr" aria-live="polite">
          {index + 1} / {steps.length}
        </span>
        <div>
          {index > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                update(index - 1);
              }}
            >
              {t("Back")}
            </button>
          )}
          <button
            type="button"
            ref={forward}
            data-generated-primary=""
            disabled={busy || !(current.option || current.custom.trim())}
            onClick={() => void next()}
          >
            {state === "failed" ? t("Try Again") : last ? t("Submit") : t("Next Question")}
          </button>
        </div>
      </div>
    </div>
  );
}
