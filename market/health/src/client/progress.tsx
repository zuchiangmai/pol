import { domain } from "@pol/locale/words";
import { CircleCheck, Loader } from "lucide-react";
import { useId } from "react";
import type { InboxState } from "./lib/health/inbox.ts";

const t = domain("health");

export function progressOf(s: InboxState): { step: number } | null {
  if (s.total <= 0) return null;
  switch (s.phase) {
    case "fetching":
      return { step: 0 };
    case "opening":
      return { step: 1 };
    case "verifying":
      return { step: 2 };
    case "saving":
      return { step: 3 };
    default:
      return null;
  }
}

export function Progress({ step, index, total }: { step: number; index: number; total: number }) {
  const id = useId();
  const labels = [
    t("Get encrypted results from the service desk"),
    t("Decrypt on this device"),
    t("Verify the testing room’s signature"),
    t("Save to the encrypted store on this device"),
  ];
  return (
    <section className="h-progress" role="status" aria-live="polite">
      <b id={id}>{t("Receiving new results ({index, number} of {total, number})…", { index, total })}</b>
      <progress aria-labelledby={id} max={total} value={Math.max(0, index - 1) + (step + 1) / 4} />
      <ol>
        {labels.map((l, i) => (
          <li key={l} data-step={i < step ? "done" : i === step ? "now" : "wait"}>
            {i < step ? (
              <CircleCheck aria-hidden="true" />
            ) : i === step ? (
              <Loader aria-hidden="true" />
            ) : (
              <span className="h-circle" aria-hidden="true" />
            )}
            {l}
          </li>
        ))}
      </ol>
      <p className="h-note">{t("When finished, the values appear on the home page.")}</p>
    </section>
  );
}
