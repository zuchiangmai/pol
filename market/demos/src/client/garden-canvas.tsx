import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { injectPreviewSandbox } from "../preview-sandbox.ts";
import type { DemosProps } from "./shared.ts";
import { outcomeErrorMessage } from "./shared.ts";

type GardenCanvasProps = Pick<DemosProps, "previewGarden" | "saveGarden" | "go" | "toast" | "t" | "renderSlot"> & {
  readonly onPreviewEscape?: DemosProps["onPreviewEscape"] | undefined;
  readonly gardenSeats?: DemosProps["gardenSeats"] | undefined;
  readonly deployGarden?: DemosProps["deployGarden"] | undefined;
  readonly defaultSeat?: string | undefined;
  readonly readOnly?: boolean | undefined;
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
      kind: "review" | "confirm" | "saving" | "saved" | "visa" | "deploying";
      html: string;
      rev: number;
      version: string;
    }
  | {
      kind: "deployed";
      html: string;
      rev: number;
      version: string;
      handle: string;
    };

export function GardenCanvas({
  job,
  deliverableId,
  title,
  previewGarden,
  saveGarden,
  gardenSeats,
  deployGarden,
  defaultSeat,
  readOnly,
  go,
  toast,
  t,
  renderSlot,
  onPreviewEscape,
  close,
  revise,
}: GardenCanvasProps): ReactNode {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [request, retry] = useState({ job, deliverableId });
  const [seatInput, setSeatInput] = useState(defaultSeat ?? "");
  const [seats, setSeats] = useState<readonly { readonly cid: string; readonly name: string }[]>([]);
  const seatListId = useId();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const rawHtml = state.kind !== "loading" && state.kind !== "error" ? state.html : "";
  const sandboxedHtml = useMemo(() => (rawHtml ? injectPreviewSandbox(rawHtml) : ""), [rawHtml]);
  useEffect(() => {
    if (!sandboxedHtml || !onPreviewEscape) return;
    return onPreviewEscape(() => frameRef.current?.contentWindow ?? null, close);
  }, [sandboxedHtml, onPreviewEscape, close]);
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
  const openVisa = () => {
    if (state.kind !== "review" && state.kind !== "saved") return;
    if (!seatInput && defaultSeat) setSeatInput(defaultSeat);
    setState({ ...state, kind: "visa" });
    void gardenSeats?.({})
      .then((res) => {
        if (res.ok) setSeats(res.data.seats);
      })
      .catch(() => {});
  };
  const deploy = async () => {
    if (!deployGarden || state.kind !== "visa") return;
    const seat = seatInput.trim();
    if (!seat) return;
    setState({ ...state, kind: "deploying" });
    const res = await deployGarden({ job, deliverableId, version: state.version, seat }).catch(() => undefined);
    if (!res) {
      toast(t("Couldn’t deploy page."), true);
      setState({ ...state, kind: "visa" });
      return;
    }
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t deploy page.")), true);
      setState({ ...state, kind: "visa" });
      return;
    }
    setState({ kind: "deployed", html: state.html, rev: state.rev, version: state.version, handle: res.data.handle });
    toast(t("Personal page deployed"));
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
            { html: sandboxedHtml, title },
            {
              entryKey: "garden",
              fallback: (
                <iframe
                  ref={frameRef}
                  className="dm-garden-frame"
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  title={title}
                  srcDoc={sandboxedHtml}
                />
              ),
            },
          )}
          {readOnly ? null : (
            <div className="dm-canvas-foot">
              {state.kind === "confirm" ? (
                <>
                  <Button onClick={() => setState({ ...state, kind: "review" })}>{t("Cancel")}</Button>
                  <Button variant="primary" onClick={() => void save()}>
                    {t("Replace Draft")}
                  </Button>
                </>
              ) : state.kind === "visa" || state.kind === "deploying" ? (
                <>
                  <input
                    className="ui-field-box dm-garden-seat"
                    list={seatListId}
                    aria-label={t("Handle")}
                    placeholder="@handle"
                    value={seatInput}
                    disabled={state.kind === "deploying"}
                    onChange={(e) => setSeatInput(e.target.value)}
                  />
                  <datalist id={seatListId}>
                    {seats.map((seat) => (
                      <option key={seat.cid} value={`@${seat.name}`} />
                    ))}
                  </datalist>
                  <Button disabled={state.kind === "deploying"} onClick={() => setState({ ...state, kind: "review" })}>
                    {t("Cancel")}
                  </Button>
                  <Button variant="primary" disabled={!seatInput.trim() || state.kind === "deploying"} onClick={() => void deploy()}>
                    {t("Deploy")}
                  </Button>
                </>
              ) : state.kind === "deployed" ? (
                <Button variant="primary" onClick={() => go(`/@${state.handle}`)}>
                  {t("Open Page")}
                </Button>
              ) : (
                <>
                  {revise ? (
                    <Button disabled={state.kind === "saving"} onClick={revise}>
                      {t("Revise")}
                    </Button>
                  ) : null}
                  {deployGarden ? (
                    <Button disabled={state.kind === "saving"} onClick={openVisa}>
                      {t("Deploy Personal Page")}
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
          )}
        </>
      )}
    </aside>
  );
}
