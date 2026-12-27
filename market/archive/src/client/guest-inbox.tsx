import { safeUrl } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { Button, ButtonLink } from "@pol/ui-kit/button";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Inbox } from "lucide-react";
import { useEffect, useState } from "react";
import type { GuestActions, GuestItem } from "./guest-actions.ts";
import type { ArchiveFace, T } from "./store.ts";

type Props = {
  readonly api: GuestActions;
  readonly event: string;
  readonly title: string;
  readonly firstPage: ArchiveFace["firstPage"];
  readonly t: T;
};

type Preview = { url: string; excerpt: string } | "failed" | "loading";

function GuestFile({ api, event, item, firstPage, t }: Props & { item: GuestItem }) {
  const [preview, show] = useState<Preview>("loading");
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    const load = async () => {
      const blob = await api.read(event, item);
      if (!active) return;
      const excerpt = item.kind === "file" ? await firstPage(new File([blob], item.name || item.title, { type: blob.type })) : "";
      if (!active) return;
      url = URL.createObjectURL(blob);
      show({ url, excerpt });
    };
    void load().catch(() => {
      if (active) show("failed");
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [api, event, item, firstPage]);
  if (preview === "loading") return <SectionSkeleton variant="rows" label={t("Loading…")} />;
  if (preview === "failed") return <span role="alert">{t("Couldn’t load the preview. Try again.")}</span>;
  return (
    <>
      {item.kind === "image" && <img src={preview.url} alt={item.title} />}
      {item.kind === "video" && (
        <video src={preview.url} controls playsInline aria-label={item.title}>
          <track kind="captions" />
        </video>
      )}
      {item.kind === "audio" && (
        <audio src={preview.url} controls aria-label={item.title}>
          <track kind="captions" />
        </audio>
      )}
      {preview.excerpt && <p dir="auto">{preview.excerpt}</p>}
      <ButtonLink href={preview.url} download={item.name || item.title}>
        {t("Download")}
      </ButtonLink>
    </>
  );
}

type Queue = { items: readonly GuestItem[] } | "failed" | "loading";
type Decision = { id: string; state: "reject" | "saving" | "failed" };

function ReviewSheet({ close, ...props }: Props & { close: () => void }) {
  const { api, event, title, t } = props;
  const [queue, setQueue] = useState<Queue>("loading");
  const [preview, setPreview] = useState<string>();
  const [decision, setDecision] = useState<Decision>();
  const [refresh, reload] = useState(0);
  const busy = decision?.state === "saving";
  useEffect(() => {
    void refresh;
    let active = true;
    void api.list(event).then(
      (items) => {
        if (active) setQueue({ items });
      },
      () => {
        if (active) setQueue("failed");
      },
    );
    return () => {
      active = false;
    };
  }, [api, event, refresh]);
  const update = () => {
    setQueue("loading");
    setDecision(undefined);
    setPreview(undefined);
    reload((n) => n + 1);
  };
  const decide = async (id: string, approve: boolean) => {
    setDecision({ id, state: "saving" });
    try {
      await api.review(event, id, approve);
      update();
    } catch {
      setDecision({ id, state: "failed" });
    }
  };
  return (
    <Sheet
      open
      title={t("Guest Uploads")}
      description={title}
      closeLabel={t("Close")}
      className="arc-guest-inbox"
      closable={!busy}
      onOpenChange={(on) => {
        if (!on && !busy) close();
      }}
      actions={
        <Button onClick={update} disabled={busy || queue === "loading"}>
          {queue === "failed" ? t("Try Again") : t("Refresh")}
        </Button>
      }
    >
      {typeof queue === "object" && queue.items.length > 0 && (
        <p className="arc-guest-expiry">{t("Unreviewed uploads are deleted after 14 days.")}</p>
      )}
      {queue === "loading" ? (
        <SectionSkeleton variant="rows" label={t("Loading…")} />
      ) : queue === "failed" ? (
        <p role="alert">{t("Couldn’t load guest uploads. Try again.")}</p>
      ) : !queue.items.length ? (
        <p role="status">{t("No uploads to review.")}</p>
      ) : (
        queue.items.map((item) => {
          const link = item.url && safeUrl(item.url);
          const open = item.id === preview;
          const state = decision?.id === item.id ? decision.state : undefined;
          return (
            <section key={item.id} className="arc-guest-item">
              <strong dir="auto">{item.title}</strong>
              {item.text && item.text !== item.title && <p dir="auto">{item.text}</p>}
              {link && (
                <a href={link} target="_blank" rel="noreferrer noopener">
                  {link}
                </a>
              )}
              {item.size > 0 && (
                <>
                  <Button className="arc-guest-preview" aria-expanded={open} onClick={() => setPreview(open ? undefined : item.id)}>
                    {open ? t("Hide Preview") : t("Preview")} · {fmt.number(Math.ceil(item.size / 1024))} KB
                  </Button>
                  {open && <GuestFile {...props} item={item} />}
                </>
              )}
              {state === "failed" && <span role="alert">{t("Couldn’t save this decision. Try again.")}</span>}
              {state === "reject" ? (
                <>
                  <span>{t("Reject and delete this upload?")}</span>
                  <div>
                    <Button onClick={() => setDecision(undefined)}>{t("Cancel")}</Button>
                    <Button variant="danger" data-confirm="" onClick={() => void decide(item.id, false)}>
                      {t("Reject")}
                    </Button>
                  </div>
                </>
              ) : (
                <div>
                  <Button disabled={busy} data-reject="" onClick={() => setDecision({ id: item.id, state: "reject" })}>
                    {t("Reject")}
                  </Button>
                  <Button variant="primary" disabled={busy} data-approve="" onClick={() => void decide(item.id, true)}>
                    {state === "saving" ? t("Saving…") : t("Approve")}
                  </Button>
                </div>
              )}
            </section>
          );
        })
      )}
    </Sheet>
  );
}

export function GuestInbox(props: Props & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const label = props.t("Guest Uploads");
  return (
    <>
      <span className="arc-mat" data-summary={props.compact || undefined}>
        <button
          type="button"
          className="arc-mat-up arc-guest-review"
          title={props.compact ? label : undefined}
          onClick={() => setOpen(true)}
        >
          <Inbox aria-hidden />
          {props.compact ? <span className="arc-mat-label">{label}</span> : label}
        </button>
      </span>
      {open && <ReviewSheet {...props} close={() => setOpen(false)} />}
    </>
  );
}
