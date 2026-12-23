import { cityWorkStatus } from "@pol/app-kit";
import { Icon } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ReceiptState } from "../work.ts";
import type { DemosFace, DemosProps, DemosTranslator } from "./shared.ts";

const POLL_MS = 15_000;
const POLLS = 40;

interface Props {
  readonly api: NonNullable<DemosFace["requests"]>;
  readonly job: string;
  readonly bot: string;
  readonly cityId: string;
  readonly id: string;
  readonly t: DemosTranslator;
  readonly go: DemosProps["go"];
}

function pending(status: string) {
  return status === "queued" || status === "running";
}

export function ServiceReply({ api: { serviceProgress, unfollowService, onWake }, job, id, bot, cityId, t, go }: Props): ReactNode {
  const [receipt, setReceipt] = useState<ReceiptState | null>();
  const refresh = useRef<() => void>(undefined);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (leaving) return;
    let live = true;
    let polls = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    async function read() {
      if (!live || busy || document.hidden) return;
      busy = true;
      clearTimeout(timer);
      const result = await serviceProgress({ job, id, cityId, bot }).catch(() => undefined);
      busy = false;
      if (!live) return;
      const value = result?.ok ? result.data : null;
      setReceipt(value);
      if (value && pending(value.status) && ++polls < POLLS) timer = setTimeout(read, POLL_MS);
    }
    refresh.current = read;
    void read();
    const unsubscribe = onWake?.(read);
    return () => {
      live = false;
      refresh.current = undefined;
      unsubscribe?.();
      clearTimeout(timer);
    };
  }, [leaving, job, id, bot, cityId, serviceProgress, onWake]);
  if (receipt === undefined || receipt?.status === "withdrawn") return null;
  const open = receipt?.status === "completed" && receipt.href;

  const stop = async () => {
    setLeaving(true);
    const result = await unfollowService({ job, id, cityId, bot, confirmed: true }).catch(() => undefined);
    if (result?.ok && result.data.status === "withdrawn") setReceipt(result.data);
    else setLeaving(false);
  };
  const isTranscription = receipt?.service === "transcription";
  const showLanguage = !!receipt && (!isTranscription || (receipt.language !== "" && receipt.language.toLowerCase() !== "auto"));
  return (
    <div className="dm-participants" role="status">
      <span className="dm-participant">
        <Icon name="a-caption" />
        {isTranscription ? t("Transcript") : t("Subtitles")}
        {showLanguage && <bdi>{receipt.language.toUpperCase()}</bdi>}
      </span>
      {open ? (
        <button type="button" className="dm-pill-btn" onClick={() => go(open)}>
          {t("Open")}
        </button>
      ) : (
        <>
          <span>{receipt && receipt.status !== "unavailable" ? cityWorkStatus(t, receipt.status) : t("Unavailable")}</span>
          <div>
            {receipt?.status !== "terminated" && (
              <button type="button" className="dm-participant" disabled={leaving} onClick={() => refresh.current?.()}>
                {t("Refresh")}
              </button>
            )}
            {receipt && pending(receipt.status) && (
              <button type="button" className="dm-participant" disabled={leaving} onClick={() => void stop()}>
                {t("Unfollow")}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
