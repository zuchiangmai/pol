import type { ServiceBridge } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { EmptyState } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useState } from "react";
import { guestInboxCommands } from "../guest-inbox.ts";
import { submitGuestItem } from "./guest-actions.ts";
import { GuestSheet } from "./guest-sheet.tsx";
import type { T } from "./store.ts";
import "./archive.css";

interface Destination {
  readonly event: string;
  readonly title: string;
}

interface UploadPageProps {
  readonly lookup: () => Promise<Destination | null>;
  readonly inbox: ServiceBridge;
  readonly onClose: () => void;
  readonly t: T;
}

export function GuestUploadPage({ lookup, inbox, onClose, t }: UploadPageProps): ReactNode {
  const [target, setTarget] = useState<Destination | "loading" | "retry" | null>("loading");
  const loading = target === "loading";
  useEffect(() => {
    if (!loading) return;
    let active = true;
    void lookup().then(
      (result) => {
        if (active) setTarget(result);
      },
      () => {
        if (active) setTarget("retry");
      },
    );
    return () => {
      active = false;
    };
  }, [lookup, loading]);

  if (loading)
    return (
      <div role="status">
        <EmptyState title={t("Loading…")} />
      </div>
    );
  if (target === "retry" || target === null) {
    return (
      <div role="alert">
        <EmptyState
          title={
            target === null
              ? t("This event isn’t accepting uploads.")
              : t("Couldn’t reach the event inbox. Check your connection and try again.")
          }
          action={
            <>
              {target === "retry" && (
                <Button
                  variant="primary"
                  onClick={() => {
                    setTarget("loading");
                  }}
                >
                  {t("Try Again")}
                </Button>
              )}
              <Button onClick={onClose}>{t("Close")}</Button>
            </>
          }
        />
      </div>
    );
  }
  const { submitGuestItem: command } = guestInboxCommands(() => inbox);
  return (
    <GuestSheet
      event={target.event}
      title={target.title}
      submit={(event, item) =>
        submitGuestItem(
          async (part) => {
            const result = await command.run(part);
            if (!result.ok) throw new Error(t(result.error.messageKey));
            return result.data;
          },
          event,
          item,
        )
      }
      preview={(file) => URL.createObjectURL(file)}
      unpreview={(url) => URL.revokeObjectURL(url)}
      onClose={onClose}
      t={t}
    />
  );
}
