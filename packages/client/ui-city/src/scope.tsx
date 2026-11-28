import type { StandardSourceBinding } from "@pol/ui";
import type { ReactNode } from "react";

export function renderArea(
  binding: StandardSourceBinding,
  { empty, children }: { readonly empty?: (() => ReactNode) | undefined; readonly children: ReactNode },
): ReactNode {
  if (binding.key === undefined) return <>{empty?.() ?? null}</>;
  return <>{children}</>;
}
