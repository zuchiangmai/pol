import { domain } from "@pol/locale/words";
import type { ReactNode } from "react";

const t = domain("health");

interface Step {
  text: ReactNode;
  keys?: { name: string; icon?: ReactNode; bare?: boolean }[];
}

export function PhoneDown({
  steps,
  check,
  note,
  children,
}: {
  steps: readonly Step[];
  check?: ReactNode;
  note?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="h-down" aria-labelledby="h-down">
      <header>
        <h2 id="h-down">{t("Put your phone down")}</h2>
        <p>{t("Look only at the device’s screen now. You don’t need your phone.")}</p>
      </header>
      {check}
      <ol className="h-down-l">
        {steps.map((s, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of steps
          <li key={i}>
            <b>{s.text}</b>
            {s.keys ? (
              <span className="h-down-k" data-side={s.keys.every((k) => k.bare) ? "" : undefined}>
                {s.keys.map((k) => (
                  <span key={k.name} className="h-key">
                    {k.icon}
                    <span className={k.bare ? "visually-hidden" : undefined}>{k.name}</span>
                  </span>
                ))}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
      <p className="h-down-w">
        <b>{t("Your result opens here by itself.")}</b>
        <small>{note ?? t("It’s fine if the screen locks. The result appears when you open your phone again.")}</small>
      </p>
      {children}
    </section>
  );
}
