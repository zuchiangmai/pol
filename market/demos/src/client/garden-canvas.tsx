import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useState } from "react";
import type { DemosProps } from "./shared.ts";
import { outcomeErrorMessage } from "./shared.ts";

type GardenCanvasProps = Pick<DemosProps, "previewGarden" | "saveGarden" | "go" | "toast" | "t" | "renderSlot"> & {
  readonly job: string;
  readonly deliverableId: string;
  readonly title: string;
  readonly close: () => void;
  readonly revise?: (() => void) | undefined;
};

type State =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "review" | "confirm" | "saving" | "saved";
      html: string;
      rev: number;
      version: string;
    };

export function GardenCanvas({
  job,
  deliverableId,
  title,
  previewGarden,
  saveGarden,
  go,
  toast,
  t,
  renderSlot,
  close,
  revise,
}: GardenCanvasProps): ReactNode {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [request, retry] = useState({ job, deliverableId });
  useEffect(() => {
    let current = true;
    setState({ kind: "loading" });
    void previewGarden(request)
      .then((res) => {
        if (current) setState(res.ok ? { kind: "review", ...res.data } : { kind: "error", message: res.error.messageKey });
      })
      .catch(() => {
        if (current) setState({ kind: "error", message: "" });
      });
    return () => {
      current = false;
    };
  }, [request, previewGarden]);
  const save = async () => {
    if (state.kind !== "review" && state.kind !== "confirm") return;
    if (state.rev > 0 && state.kind === "review") {
      setState({ ...state, kind: "confirm" });
      return;
    }
    setState({ ...state, kind: "saving" });
    const res = await saveGarden({ job, deliverableId, expectedRev: state.rev, version: state.version }).catch(() => undefined);
    if (!res) {
      setState({ kind: "error", message: t("Couldn’t save draft.") });
      return;
    }
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t save draft.")), true);
      setState({ kind: "error", message: res.error.messageKey });
      return;
    }
    setState({ ...state, kind: "saved" });
    toast(t("Draft saved"));
  };
  return (
    <aside className="dm-canvas-pane" data-reader="" aria-label={t("Garden")}>
      <div className="dm-drawer-top">
        <span className="dm-paper-kind">{t("Garden")}</span>
        <strong className="dm-garden-title" dir="auto">
          {title}
        </strong>
        <div className="dm-acts">
          <button type="button" aria-label={t("Close")} className="dm-icon-pill" onClick={close}>
            ×
          </button>
        </div>
      </div>
      {state.kind === "loading" ? (
        <div role="status" className="dm-garden-status">
          {t("Preparing preview…")}
        </div>
      ) : state.kind === "error" ? (
        <div className="dm-garden-status" role="alert">
          {state.message || t("Couldn’t open preview.")}
          <Button onClick={() => retry({ job, deliverableId })}>{t("Retry")}</Button>
        </div>
      ) : (
        <>
          {renderSlot(
            "demos.garden",
            { html: state.html, title },
            {
              entryKey: "garden",
              fallback: (
                <iframe
                  className="dm-garden-frame"
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  title={title}
                  srcDoc={state.html}
                />
              ),
            },
          )}
          <div className="dm-canvas-foot">
            {state.kind === "confirm" ? (
              <>
                <Button onClick={() => setState({ ...state, kind: "review" })}>{t("Cancel")}</Button>
                <Button variant="primary" onClick={() => void save()}>
                  {t("Replace Draft")}
                </Button>
              </>
            ) : (
              <>
                {revise ? (
                  <Button disabled={state.kind === "saving"} onClick={revise}>
                    {t("Revise")}
                  </Button>
                ) : null}
                {state.kind === "saved" ? (
                  <Button variant="primary" onClick={() => go("/garden/studio")}>
                    {t("Open Garden")}
                  </Button>
                ) : (
                  <Button variant="primary" disabled={state.kind === "saving"} onClick={() => void save()}>
                    {t("Save Draft", { $ctx: "Garden" })}
                  </Button>
                )}
              </>
            )}
          </div>
        </>
      )}
    </aside>
  );
}
