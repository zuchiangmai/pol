import type { ServiceBridge } from "@pol/app-kit";
import { Button, ButtonLink } from "@pol/ui-kit/button";
import { EmptyState } from "@pol/ui-kit/page-state";
import { Upload } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { guestInboxCommands } from "../guest-inbox.ts";
import { submitGuestItem } from "./guest-actions.ts";
import { EventGallery, type GuestGalleryData } from "./guest-gallery.tsx";
import { GuestSheet } from "./guest-sheet.tsx";
import type { T } from "./store.ts";
import "./archive.css";

export type { GuestGalleryData };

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

function useDestination(lookup: UploadPageProps["lookup"]) {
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

  return { target, retry: () => setTarget("loading") };
}

export function GuestUploadPage({ lookup, inbox, onClose, t }: UploadPageProps): ReactNode {
  const { target, retry } = useDestination(lookup);
  if (target === "loading")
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
                <Button variant="primary" onClick={retry}>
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
  return <GuestForm target={target} inbox={inbox} onClose={onClose} t={t} />;
}

export function AccountGallery({ gallery, t }: { readonly gallery: GuestGalleryData; readonly t: T }): ReactNode {
  const action = (
    <ButtonLink data-upload="" variant="primary" href={gallery.uploadHref} style={{ color: "var(--ui-on-accent)" }}>
      <Upload aria-hidden="true" />
      {t("Upload Materials")}
    </ButtonLink>
  );
  return <EventGallery gallery={gallery} action={action} t={t} />;
}

export function GuestGallery({
  gallery,
  lookup,
  inbox,
  t,
}: Omit<UploadPageProps, "onClose"> & { readonly gallery: GuestGalleryData }): ReactNode {
  const { target, retry } = useDestination(lookup);
  const [adding, setAdding] = useState(false);
  const ready = target && typeof target === "object" && target.event === gallery.event;
  const action =
    target === "retry" ? (
      <Button onClick={retry}>{t("Try Again")}</Button>
    ) : ready || target === "loading" ? (
      <Button data-upload="" variant="primary" disabled={!ready} onClick={() => setAdding(true)}>
        <Upload aria-hidden="true" />
        {t("Upload Materials")}
      </Button>
    ) : null;
  return (
    <>
      <EventGallery gallery={gallery} action={action} t={t}>
        {target === "retry" && <p role="alert">{t("Couldn’t reach the event inbox. Check your connection and try again.")}</p>}
      </EventGallery>
      {adding && ready && <GuestForm target={target} inbox={inbox} onClose={() => setAdding(false)} t={t} />}
    </>
  );
}

function GuestForm({ target, inbox, onClose, t }: Omit<UploadPageProps, "lookup"> & { readonly target: Destination }): ReactNode {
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
