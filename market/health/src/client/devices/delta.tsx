import { domain } from "@pol/locale/words";
import { ArrowDown, ArrowUp } from "lucide-react";

const t = domain("health");

export function Delta({ up, text, signed, label = true }: { up: boolean; text: string; signed: string; label?: boolean }) {
  return (
    <span className="h-sec-d" data-dir={up ? "up" : "down"} role="img" aria-label={t("Compared with last time: {d}", { d: signed })}>
      {label ? <span className="h-sec-dl">{t("vs. last time")}</span> : null}
      {up ? <ArrowUp /> : <ArrowDown />}
      {text}
    </span>
  );
}
