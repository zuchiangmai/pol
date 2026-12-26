import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useState } from "react";
import { Confirm } from "../../parts.tsx";

const t = domain("health");

export function useLeave(running: boolean, back: () => void): { back: () => void; button: ReactNode; dialog: ReactNode } {
  const [asked, setAsked] = useState(false);
  if (asked && !running) setAsked(false);
  return {
    back: running ? () => setAsked(true) : back,
    button: (
      <Button variant="secondary" className="h-down-x" onClick={() => setAsked(true)}>
        {t("Leave this page")}
      </Button>
    ),
    dialog: (
      <Confirm
        open={asked}
        onOpenChange={setAsked}
        title={t("Leave this page?")}
        description={t("The test keeps going and its result is saved by itself. Scan the code on the device to come back.")}
        cancelLabel={t("Stay")}
        actionLabel={t("Leave")}
        onAction={back}
      />
    ),
  };
}
