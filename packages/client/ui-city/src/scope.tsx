// What a session-scoped area draws (dsh's SessionProvider seat), as dsh's
// ui-session draws it (dsh-client-ui-session src/client/session-provider.tsx):
// the area's body while a city is bound, its empty branch while none is.

import type { StandardSourceBinding } from "@pol/ui";
import type { ReactNode } from "react";

export function renderArea(
  binding: StandardSourceBinding,
  { empty, children }: { readonly empty?: (() => ReactNode) | undefined; readonly children: ReactNode },
): ReactNode {
  if (binding.key === undefined) return <>{empty?.() ?? null}</>;
  return <>{children}</>;
}
