import { domain, fmt } from "@pol/locale/words";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

const t = domain("health");

export function SourceFold({ names, children }: { names: readonly string[]; children: ReactNode }) {
  const list = fmt.list([...new Set(names.filter(Boolean))]);
  return (
    <details className="h-srcs">
      <summary>
        <span className="h-srcs-s">
          <span className="h-srcs-t">{t("Sources: {names}", { names: list })}</span>
          <ChevronDown aria-hidden="true" />
        </span>
      </summary>
      <div className="h-srcs-l">{children}</div>
    </details>
  );
}
