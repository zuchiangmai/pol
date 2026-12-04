import type { CSSProperties, ReactNode } from "react";
import { useState } from "react";
import type { Step } from "../model.ts";
import { Crest, roleWord } from "./identity.tsx";
import { useCountUp, useSettled } from "./motion.ts";
import { enter } from "./page.tsx";
import type { UpgradeWords } from "./words.ts";

const ROLE = { $ctx: "Row name: this person's role in the city (resident, coordinator, curator)" };

function refusedLine(code: string, tId: UpgradeWords["id"]): string {
  if (code === "key-not-current")
    return tId(
      "The old key on this device is no longer the one this old identity uses (the key was changed on another device). Your old records were not signed again; please upgrade on the device where the key was changed.",
    );
  if (code === "no-did-log")
    return tId(
      "The data this city brought over from the old version has no identity log for this identity, so the new identity could not be linked to the old one and your old records were not signed again. The new identity is ready; please give this code to a coordinator of the city: {code}",
      { code },
    );
  if (code === "did-log-invalid" || code === "did-log-forked" || code === "did-deactivated")
    return tId(
      "This old identity’s identity log did not pass the check, so it could not be linked and your old records were not signed again. The new identity is ready; please give this code to a coordinator of the city: {code}",
      {
        code,
      },
    );
  return tId(
    "The statement that links the new identity to the old one did not pass the city’s check, so your old records were not signed again. The new identity is ready; please give this code to a coordinator of the city: {code}",
    {
      code,
    },
  );
}

type Shown =
  | { readonly kind: "done"; readonly text: string }
  | { readonly kind: "wait" | "run"; readonly text: string }
  | { readonly kind: "count"; readonly text: string }
  | { readonly kind: "off" }
  | { readonly kind: "failed"; readonly text: string };

function modelSaid(sentence: string, tModel: UpgradeWords["model"]): string {
  try {
    return tModel(sentence);
  } catch {
    return sentence;
  }
}

function failure(step: Step, words: UpgradeWords): string {
  const error = step.id === "intake" ? undefined : step.detail.error;
  if (error !== undefined) return modelSaid(error, words.model);
  const refused = step.id === "standing" || step.id === "records" ? step.detail.refused : undefined;
  return refused === undefined ? words.os("Couldn’t run") : refusedLine(refused, words.id);
}

function shownOf(step: Step, count: number, words: UpgradeWords): Shown {
  const { upgrade: t, os: tOs } = words;
  if (step.state === "failed") return { kind: "failed", text: failure(step, words) };
  if (step.state === "offline") return { kind: "off" };
  const done = step.state === "done";
  const waits = step.state === "running" ? "run" : "wait";
  if (step.id === "identity") {
    if (done) return { kind: "done", text: t("Created") };
    return step.state === "running" && step.detail.registering
      ? { kind: "run", text: t("Registering with PLC") }
      : { kind: waits, text: tOs("Waiting") };
  }
  if (step.id === "name") {
    return done && step.detail.name !== undefined ? { kind: "done", text: `@${step.detail.name}` } : { kind: waits, text: tOs("Waiting") };
  }
  if (step.id === "standing")
    return done ? { kind: "done", text: roleWord(step.detail.roles, words) } : { kind: waits, text: t("Waiting for the city") };
  if (step.id === "records") {
    const sending = step.detail.sending ?? 0;
    if (done && sending > 0) {
      const all = Math.max(step.detail.last, sending);
      return { kind: "count", text: t("Sending to the city · {a} of {b} received", { a: all - sending, b: all }) };
    }
    if (done) return { kind: "done", text: t("{b} signed again", { b: count }) };
    if (step.state === "running" && step.detail.total > 0) {
      return { kind: "count", text: t("Signing again · {a} of {b}", { a: Math.min(count, step.detail.total), b: step.detail.total }) };
    }
    return { kind: waits, text: tOs("Waiting") };
  }
  return done ? { kind: "done", text: t("Restored") } : { kind: waits, text: tOs("Waiting") };
}

function Status({ shown, live, t }: { readonly shown: Shown; readonly live: boolean; readonly t: UpgradeWords["upgrade"] }): ReactNode {
  const [pop] = useState(live);
  const also = pop ? " upg-pop" : "";
  if (shown.kind === "done") {
    return (
      <span className={`upg-pill ok${also}`}>
        <span aria-hidden="true">✓</span>
        {shown.text}
      </span>
    );
  }
  if (shown.kind === "count") {
    return (
      <span className={`upg-doing${also}`}>
        <span className="upg-spin" aria-hidden="true" />
        {shown.text}
      </span>
    );
  }
  if (shown.kind === "off") return <span className={`upg-off${also}`}>{t("Offline. Continues when you’re online.")}</span>;
  if (shown.kind === "failed") return <span className={`upg-bad${also}`}>{shown.text}</span>;
  return (
    <span className={`upg-pill${also}`}>
      {shown.kind === "run" ? <span className="upg-spin" aria-hidden="true" /> : null}
      {shown.text}
    </span>
  );
}

function label(step: Step, words: UpgradeWords): ReactNode {
  const { upgrade: t, os: tOs, kernel: tKernel, sola: tSola } = words;
  if (step.id === "identity") {
    return (
      <span>
        {tOs("Identity ID")}
        <small>{t("Your signing key is unchanged")}</small>
      </span>
    );
  }
  if (step.id === "name") return <span>{tKernel("Name")}</span>;
  if (step.id === "standing") return <span>{t("Role", ROLE)}</span>;
  if (step.id === "records") return <span>{t("Records")}</span>;
  return <span>{tSola("Auto-Import")}</span>;
}

function fraction(step: Step): number {
  if (step.state === "done") return 1;
  if (step.id !== "records" || step.state !== "running" || step.detail.total <= 0) return 0;
  return Math.max(0, Math.min(1, step.detail.written / step.detail.total));
}

const drawn = (step: Step): boolean => !(step.id === "standing" && step.state === "done" && !step.detail.resident);

interface MigrateScreenProps {
  readonly steps: readonly Step[];
  readonly leave: () => void;
  readonly words: UpgradeWords;
}

export function MigrateScreen({ steps, leave, words }: MigrateScreenProps): ReactNode {
  const { upgrade: t, id: tId } = words;
  const live = useSettled();
  const records = steps.find((s) => s.id === "records");
  const count = useCountUp(records?.id === "records" ? records.detail.written : 0);
  const rows = steps.filter(drawn);
  const done = steps.length > 0 && steps.every((s) => s.state === "done");
  const waiting = records?.id === "records" ? records.detail.waiting : 0;
  const parts = rows.map(fraction);
  const percent = parts.length === 0 ? 0 : Math.round((100 * parts.reduce((a, b) => a + b, 0)) / parts.length);

  return (
    <>
      {done ? <Crest className={live ? "upg-crest upg-pop" : "upg-crest upg-in"} /> : null}
      <h2 {...enter(0, "upg-mh")}>
        {done ? (
          <span className="upg-tick upg-pop" aria-hidden="true">
            <svg
              aria-hidden="true"
              viewBox="0 0 12 12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M2.6 6.3l2.3 2.3 4.5-4.9" />
            </svg>
          </span>
        ) : null}
        <span aria-live="polite">{done ? t("Move complete") : t("Moving your data…")}</span>
      </h2>
      <div
        {...enter(1, done ? "upg-segs done" : "upg-segs")}
        role="progressbar"
        aria-label={t("Move progress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        {rows.map((step, i) => (
          <span key={step.id} className={step.state === "running" ? "upg-seg live" : "upg-seg"}>
            <span className="upg-fill" style={{ transform: `scaleX(${parts[i] ?? 0})` } as CSSProperties} />
          </span>
        ))}
      </div>
      <ul className="upg-card upg-rows">
        {rows.map((step, i) => {
          const shown = shownOf(step, count, words);
          return (
            <li
              key={step.id}
              {...enter(i + 2, shown.kind === "failed" ? "upg-row failed" : "upg-row")}
              data-step={step.id}
              data-state={step.state}
            >
              {label(step, words)}
              <span className="upg-stat">
                <Status key={shown.kind} shown={shown} live={live} t={t} />
              </span>
            </li>
          );
        })}
      </ul>
      <p className="upg-note">
        {done
          ? waiting > 0
            ? tId(
                "{waiting, plural, one {# more waits} other {# more wait}} for others to upgrade too; they’re added automatically each time you open the app.",
                { waiting },
              )
            : ""
          : t("You can leave this page. The move continues in the background.")}
      </p>
      <button type="button" className={done ? "btn primary upg-wide" : "btn upg-wide"} onClick={leave}>
        {tId("Go to Home")}
      </button>
    </>
  );
}
