import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { Qr, Sigil } from "@pol/ui-kit/figures";
import type {} from "@pol/ui-widgets/model";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Booklet, VisaPage } from "../model.ts";
import { copyTextToClipboard } from "./pass-widget.ts";
import "./pass.css";

export interface PassFace {
  readonly hooks: { readonly booklet: Source<Booklet>; readonly code: Source<string> };
  readonly copyDid?: ((did: string) => Promise<boolean> | boolean) | undefined;
  readonly login?: (() => void) | undefined;
  readonly signup?: (() => void) | undefined;
}

type Props = EntryProps<"desk.widget", PassFace, never, "pol-passport">;
type QuickProps = EntryProps<"desk.quick", PassFace, never, "pol-passport">;
type Say = Props["t"];

type Standing = "resident" | "coordinator" | "waiting" | "visiting";

export function standingOf(pages: readonly VisaPage[]): Standing {
  const here = pages.find((page) => page.here);
  if (here?.kind === "resident") return here.coordinator ? "coordinator" : "resident";
  if (here?.kind === "waiting") return "waiting";
  return "visiting";
}

const STANDING: Readonly<Record<Standing, (t: Say) => string>> = {
  resident: (t) => t("Resident here"),
  coordinator: (t) => t("Coordinator here"),
  waiting: (t) => t("Awaiting admission"),
  visiting: (t) => t("Visiting"),
};

const STAMP: Readonly<Record<Standing, (t: Say) => string>> = {
  resident: (t) => t("RESIDENT"),
  coordinator: (t) => t("COORD"),
  waiting: (t) => t("PENDING"),
  visiting: (t) => t("VISITING"),
};

function CivicSealWatermark(): ReactNode {
  return (
    <svg className="pp-seal-svg" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r="52" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="3 3" />
      <circle cx="60" cy="60" r="40" fill="none" stroke="currentColor" strokeWidth="1" />
      <circle cx="60" cy="60" r="26" fill="none" stroke="currentColor" strokeWidth="0.8" strokeDasharray="2 2" />
      <polygon points="60,22 72,56 60,48 48,56" fill="none" stroke="currentColor" strokeWidth="1" />
    </svg>
  );
}

export function PassportPass({ mark, name, useBooklet, useCode, login, signup, t }: Props): ReactNode {
  const did = useBooklet((booklet) => booklet.holder.did);
  const holder = useBooklet((booklet) => booklet.holder.name);
  const handle = useBooklet((booklet) => booklet.pages.find((page) => page.here)?.handle ?? "");
  const standing = useBooklet((booklet) => standingOf(booklet.pages));
  const code = useCode((text) => text);

  if (did === undefined) {
    return (
      <div className="pp-w" data-guest="">
        <DeskCard>
          <CivicSealWatermark />
          <span className="pp-notch pp-notch-left" aria-hidden="true" />
          <span className="pp-notch pp-notch-right" aria-hidden="true" />
          <DeskHead
            mark={mark}
            name={name}
            href="/passport"
            light
            aside={
              <span className="pp-stamp" data-standing="visiting">
                {STAMP.visiting(t)}
              </span>
            }
          />
          <div className="pp-guest-stub">
            <span className="pp-guest-sigil" aria-hidden="true">
              <Sigil value="did:zu:guest" size={34} />
            </span>
            <div className="pp-guest-copy">
              <b className="pp-w-name">{t("Civic Visa · Visiting")}</b>
              <span className="pp-w-standing">did:zu</span>
            </div>
          </div>
          <div className="pp-guest-acts">
            <a
              className="pp-guest-btn"
              href="/login"
              data-no-quick=""
              onClick={
                login
                  ? (event) => {
                      event.preventDefault();
                      login();
                    }
                  : undefined
              }
            >
              {t("Sign In")}
            </a>
            <a
              className="pp-guest-btn"
              data-primary=""
              href="/new"
              data-no-quick=""
              onClick={
                signup
                  ? (event) => {
                      event.preventDefault();
                      signup();
                    }
                  : undefined
              }
            >
              {t("Join")}
            </a>
          </div>
        </DeskCard>
      </div>
    );
  }

  return (
    <div className="pp-w">
      <DeskCard>
        <CivicSealWatermark />
        <span className="pp-notch pp-notch-left" aria-hidden="true" />
        <span className="pp-notch pp-notch-right" aria-hidden="true" />
        <a className="pp-w-qr" href="/passport#code" aria-label={t("Identity code")}>
          {code === "" ? null : <Qr value={code} />}
        </a>
        <DeskHead
          mark={mark}
          name={name}
          href="/passport"
          light
          aside={
            <span className="pp-stamp" data-standing={standing}>
              {STAMP[standing](t)}
            </span>
          }
        />
        <div className="pp-w-who">
          <b className="pp-w-name">{holder === "" ? t("Holder") : holder}</b>
          {handle !== "" ? <span className="pp-w-handle">@{handle}</span> : null}
        </div>
        <span className="pp-w-standing">{STANDING[standing](t)}</span>
        <a className="pp-w-scan" href="/passport#scan" data-no-quick="">
          {t("Scan")}
        </a>
      </DeskCard>
    </div>
  );
}

export function PassportQuick({ useBooklet, useCode, copyDid, login, signup, close, go, t }: QuickProps): ReactNode {
  const [flipped, setFlipped] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const did = useBooklet((booklet) => booklet.holder.did);
  const holder = useBooklet((booklet) => booklet.holder.name);
  const pages = useBooklet((booklet) => booklet.pages);
  const code = useCode((text) => text);

  const standing = standingOf(pages);
  const here = pages.find((page) => page.here);
  const handle = here?.handle ?? "";
  const cityName = here?.name ?? "";
  const activeVisas = pages.filter((page) => page.kind === "resident").length;
  const holderLabel = did === undefined ? t("Civic Visa · Visiting") : holder === "" ? t("Holder") : holder;

  const onCopyDid = (): void => {
    if (did === undefined) return;
    const write = copyDid ?? copyTextToClipboard;
    void Promise.resolve(write(did)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div className="pp-q">
      <div className="pp-flip-scene">
        <div className="pp-flip-card" data-flipped={flipped ? "" : undefined}>
          <section className="pp-flip-face pp-front" aria-hidden={flipped || undefined}>
            <span className="pp-notch pp-notch-left" aria-hidden="true" />
            <span className="pp-notch pp-notch-right" aria-hidden="true" />
            <div className="pp-front-main">
              <div className="pp-q-qr">
                {did === undefined ? (
                  <Sigil value="did:zu:guest" size={108} />
                ) : code === "" ? (
                  <Sigil value={did} size={108} />
                ) : (
                  <Qr value={code} />
                )}
              </div>
              <div className="pp-front-meta">
                <span className="pp-stamp" data-standing={standing}>
                  {STAMP[standing](t)}
                </span>
                <b className="pp-q-name">{holderLabel}</b>
                {handle !== "" ? <span className="pp-q-handle">@{handle}</span> : null}
                {did !== undefined ? (
                  <span className="pp-q-standing">{STANDING[standing](t)}</span>
                ) : (
                  <span className="pp-q-handle">did:zu</span>
                )}
                {cityName !== "" ? <span className="pp-q-city">{cityName}</span> : null}
              </div>
            </div>
            <div className="pp-face-bar">
              {did === undefined ? (
                <>
                  <button
                    className="pp-q-btn"
                    type="button"
                    onClick={() => {
                      close();
                      if (login) login();
                      else go("/login");
                    }}
                  >
                    {t("Sign In")}
                  </button>
                  <button
                    className="pp-q-btn"
                    data-primary=""
                    type="button"
                    onClick={() => {
                      close();
                      if (signup) signup();
                      else go("/new");
                    }}
                  >
                    {t("Join")}
                  </button>
                </>
              ) : (
                <button className="pp-q-btn" type="button" onClick={() => go("/passport#scan")}>
                  {t("Scan")}
                </button>
              )}
              <button className="pp-flip-btn" type="button" onClick={() => setFlipped(true)}>
                {t("Flip to Contact Card")}
              </button>
            </div>
          </section>

          <section className="pp-flip-face pp-back" aria-hidden={!flipped || undefined}>
            <div className="pp-back-top">
              <Sigil value={did ?? "did:zu:guest"} size={42} className="pp-back-sigil" />
              <div className="pp-back-who">
                <b className="pp-back-name">{holderLabel}</b>
                <span className="pp-back-visa">{cityName !== "" ? `${cityName} · ${STANDING[standing](t)}` : STANDING[standing](t)}</span>
              </div>
              <span className="pp-back-count">{t("{count} visas", { count: activeVisas })}</span>
            </div>

            <div className="pp-did-box">
              <span className="pp-did-label">DID</span>
              <code className="pp-q-did">{did ?? "did:zu:…"}</code>
            </div>

            <div className="pp-face-bar">
              {did !== undefined ? (
                <button className="pp-copy-btn" type="button" data-copied={copied ? "" : undefined} onClick={onCopyDid}>
                  {copied ? t("Copied") : t("Copy DID")}
                </button>
              ) : null}
              <button className="pp-open-btn" type="button" onClick={() => go("/passport")}>
                {t("Open Passport")}
              </button>
              <button className="pp-flip-btn" type="button" onClick={() => setFlipped(false)}>
                {t("Flip to Check-in QR")}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
