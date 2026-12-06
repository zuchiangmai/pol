import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { type ChangeEvent, type CSSProperties, type FormEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HeldVisaInvite, Holder, PassportModel, VisaPage } from "../model.ts";
import { type Book, createBook } from "./book.ts";
import type { ScreenRect } from "./browser.ts";
import type { IslandController, IslandSceneOptions } from "./invitation-scene.ts";
import { Contents, type PassportWords } from "./sheets.tsx";
import "./invitation.css";

interface PreparedPassportDraft {
  readonly did: string;
  readonly recoveryKey: string;
}

export interface InvitationIdentity {
  readonly prepareDraft?: ((handle: string) => Promise<PreparedPassportDraft | undefined>) | undefined;
  readonly makePreparedCard?:
    | ((draft: PreparedPassportDraft, handle: string) => Promise<{ readonly blob: Blob; readonly fileName: string } | undefined>)
    | undefined;
  readonly claimWithNewPassport?: ((handle: string, recoveryKey: string, nickname?: string) => Promise<string>) | undefined;
  readonly signInWithKey?: ((account: string, key: string) => Promise<string>) | undefined;
  readonly signInWithSheet?: ((file: Blob) => Promise<string>) | undefined;
  readonly enterCity?: ((address?: string) => void) | undefined;
  readonly bootedDid?: (() => string | undefined) | undefined;
  readonly readCityError?: ((city: string) => string) | undefined;
}

export interface InvitationBrowser {
  readonly mountIsland?: ((canvas: HTMLCanvasElement, options: IslandSceneOptions) => IslandController) | undefined;
  readonly copyText?: ((text: string) => Promise<boolean>) | undefined;
  readonly downloadBlob?: ((blob: Blob, fileName: string) => void) | undefined;
  readonly originHost?: (() => string) | undefined;
  readonly measureRect?: ((el: HTMLElement) => ScreenRect) | undefined;
  readonly animateFromRect?: ((target: HTMLElement, from: ScreenRect) => void) | undefined;
  readonly calm: () => boolean;
}

type Stage = "invite" | "garden" | "passport";
type KeyWay = "manager" | "card";
type AuthMode = "create" | "signin";

interface InvitationViewProps extends InvitationIdentity, InvitationBrowser {
  readonly held: HeldVisaInvite | null;
  readonly holder: Holder;
  readonly visa: VisaPage | undefined;
  readonly visasCount: number;
  readonly wide: boolean;
  readonly search: string;
  readonly renderGarden: (handle: string) => ReactNode;
  readonly claim: PassportModel["claim"];
  readonly go: (path: string, options?: { readonly replace?: boolean }) => void;
  readonly words: PassportWords;
  readonly t: (key: string, values?: Record<string, string | number>) => string;
}

function groupedKey(key: string): string {
  const at = key.indexOf(":");
  if (at < 0) return key;
  const body = key.slice(at + 1).replace(/\s+/g, "");
  return `${key.slice(0, at + 1)}${body.replace(/(.{4})(?=.)/g, "$1 ")}`;
}

function firstNameOf(cardName: string, handle: string): string {
  const clean = cardName.trim();
  if (clean === "") return `@${handle}`;
  return clean.split(/\s+/)[0] || clean;
}

function MrzLine({ did }: { readonly did: string }): ReactNode {
  const up = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "<");
  const id = up(did.replace(/^did:zu:/, ""));
  return (
    <p className="pf-mrz" aria-hidden="true">
      {`P<ZU<${id.slice(0, 39)}`.padEnd(44, "<")}
      <br />
      {`${id.slice(0, 24)}<<<`.padEnd(44, "<")}
    </p>
  );
}

const wantsPassportStage = (search: string): boolean => /(?:^|[?&])stage=passport(?:&|$)/.test(search);

export function InvitationView({
  held,
  holder,
  visa,
  visasCount,
  wide,
  search,
  renderGarden,
  claim,
  go,
  words,
  t,
  prepareDraft,
  makePreparedCard,
  claimWithNewPassport,
  signInWithKey,
  signInWithSheet,
  enterCity,
  bootedDid,
  readCityError,
  mountIsland,
  copyText,
  downloadBlob,
  originHost,
  measureRect,
  animateFromRect,
  calm,
}: InvitationViewProps): ReactNode {
  const [latched, setLatched] = useState<HeldVisaInvite | null>(held);
  useEffect(() => {
    if (held) setLatched(held);
  }, [held]);

  const target = held ?? latched;
  const [stage, setStage] = useState<Stage>(() => (wantsPassportStage(search) ? "passport" : "invite"));
  const [flying, setFlying] = useState(false);
  const [draft, setDraft] = useState<PreparedPassportDraft | undefined>(undefined);
  const [way, setWay] = useState<KeyWay>("manager");
  const [authMode, setAuthMode] = useState<AuthMode>("create");
  const [savedKey, setSavedKey] = useState(false);
  const [copied, setCopied] = useState(false);
  const [cardSaved, setCardSaved] = useState(false);
  const [accountInput, setAccountInput] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [stamped, setStamped] = useState(false);
  const [stampedDid, setStampedDid] = useState<string | undefined>(undefined);
  const [finalHandle, setFinalHandle] = useState<string>("");
  const [at, setAt] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const islandRef = useRef<IslandController | undefined>(undefined);
  const peekRef = useRef<HTMLButtonElement>(null);
  const fromRectRef = useRef<ScreenRect | undefined>(undefined);
  const bookWrapRef = useRef<HTMLDivElement>(null);
  const bookElRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<Book | undefined>(undefined);
  const stampedTurnedRef = useRef(false);

  useEffect(() => {
    if (!target) go("/passport", { replace: true });
  }, [target, go]);

  useEffect(() => {
    if (wantsPassportStage(search)) setStage("passport");
  }, [search]);

  const handle = target?.handle ?? "";
  useEffect(() => {
    if (!handle || holder.did !== undefined || !prepareDraft) return;
    let alive = true;
    void prepareDraft(handle)
      .then((res) => {
        if (alive && res) setDraft(res);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [handle, holder.did, prepareDraft]);

  useEffect(() => {
    if (stage !== "invite" || !target || !canvasRef.current || !mountIsland) return;
    const ctrl = mountIsland(canvasRef.current, {
      cityDid: target.city,
      cityName: target.cityName,
      handle: target.handle,
    });
    islandRef.current = ctrl;
    return () => {
      ctrl.destroy();
      islandRef.current = undefined;
    };
  }, [stage, target, mountIsland]);

  useLayoutEffect(() => {
    if (stage !== "passport") {
      bookRef.current?.destroy();
      bookRef.current = undefined;
      return;
    }
    const el = bookElRef.current;
    if (!el) return;
    const openCover = (): void => {
      if (made.turned() === 0) made.go(1, 80);
    };
    const made = createBook(el, {
      wide,
      onTurn: (n) => setAt(n),
      onOpen: openCover,
    });
    bookRef.current = made;

    const wrap = bookWrapRef.current;
    const rect = fromRectRef.current;
    fromRectRef.current = undefined;
    if (wrap && rect && animateFromRect) {
      animateFromRect(wrap, rect);
    }

    if (stamped) {
      made.set(2);
      setAt(2);
      return () => {
        made.destroy();
        bookRef.current = undefined;
      };
    }

    const delay = calm() ? 0 : 340;
    const timer = setTimeout(openCover, delay);
    return () => {
      clearTimeout(timer);
      made.destroy();
      bookRef.current = undefined;
    };
  }, [stage, wide, animateFromRect, calm, stamped]);

  useLayoutEffect(() => {
    const b = bookRef.current;
    if (!b || stage !== "passport") return;
    b.sync();
    if (stamped && !stampedTurnedRef.current) {
      stampedTurnedRef.current = true;
      b.go(2, 60);
    }
  });

  if (!target) return <div className="inv-stage" />;

  const host = originHost?.() || "zuzalu";
  const displayName = target.cardName || holder.name || `@${target.handle}`;
  const firstName = firstNameOf(target.cardName || holder.name, target.handle);
  const activeDid = holder.did ?? stampedDid ?? draft?.did ?? target.city;
  const shownHandle = finalHandle || target.handle;
  const pageHue = visa?.hue ?? 160;

  const onSeePage = (): void => {
    if (flying) return;
    setFlying(true);
    if (islandRef.current) {
      islandRef.current.flyToCourtyard(() => {
        setFlying(false);
        setStage("garden");
      });
    } else {
      setFlying(false);
      setStage("garden");
    }
  };

  const onAcceptPeek = (): void => {
    if (peekRef.current && measureRect) {
      fromRectRef.current = measureRect(peekRef.current);
    }
    setStage("passport");
  };

  const onCopyKey = async (): Promise<void> => {
    if (!draft) return;
    await copyText?.(draft.recoveryKey);
    setCopied(true);
    setSavedKey(true);
    setErr("");
  };

  const onSaveCard = async (): Promise<void> => {
    if (!draft || !makePreparedCard || !downloadBlob) return;
    setBusy(true);
    setErr("");
    try {
      const card = await makePreparedCard(draft, target.handle);
      if (card) {
        downloadBlob(card.blob, card.fileName);
        setCardSaved(true);
        setSavedKey(true);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const finishClaim = async (keep: boolean): Promise<void> => {
    await claim(target.city, keep);
    const claimErr = readCityError?.(target.city) ?? "";
    if (claimErr !== "") throw new Error(claimErr);
    setFinalHandle(keep && visa?.handle ? visa.handle : target.handle);
    setStamped(true);
  };

  const onStamp = async (keep = false): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      if (holder.did === undefined) {
        if (!draft || !claimWithNewPassport) throw new Error(t("Passport key is still preparing. Try again."));
        const createdDid = await claimWithNewPassport(target.handle, draft.recoveryKey, undefined);
        if (createdDid) setStampedDid(createdDid);
      }
      await finishClaim(keep);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onSignInSubmit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || !signInWithKey) return;
    setBusy(true);
    setErr("");
    try {
      const nextDid = await signInWithKey(accountInput, keyInput);
      const booted = bootedDid?.();
      if (booted !== undefined && nextDid !== "" && nextDid !== booted) {
        enterCity?.("/passport/welcome?stage=passport");
        return;
      }
      if (nextDid) setStampedDid(nextDid);
      setKeyInput("");
      await finishClaim(false);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const onPickSheet = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || busy || !signInWithSheet) return;
    setBusy(true);
    setErr("");
    try {
      const nextDid = await signInWithSheet(file);
      const booted = bootedDid?.();
      if (booted !== undefined && nextDid !== "" && nextDid !== booted) {
        enterCity?.("/passport/welcome?stage=passport");
        return;
      }
      if (nextDid) setStampedDid(nextDid);
      await finishClaim(false);
    } catch (ex) {
      setErr(ex instanceof Error ? ex.message : String(ex));
    } finally {
      setBusy(false);
    }
  };

  const coverFace = (
    <div className="pf-face pf-cv">
      <i className="pf-cv-glint" aria-hidden="true" />
      <span className="pf-zu">ZUZALU</span>
      <i className="pf-emb" role="img" aria-label="Zuzalu" />
      <span className="pf-hint">{target.cityName}</span>
    </div>
  );

  const spread1LeftFace = (
    <div className="pf-face pf-pg pf-me inv-pg inv-pg-welcome">
      <p className="pf-k">
        {t("Invitation")}
        <span className="pf-here">{target.cityName}</span>
      </p>
      <span className="inv-pg-sigil">
        <Contents>
          <Sigil value={target.city} size={54} />
        </Contents>
      </span>
      <h3 className="inv-h3">{t("Welcome, {name}", { name: firstName })}</h3>
      <p className="inv-pg-body">
        {t("Your personal page at {site} and your resident pass for {city} are ready whenever you are.", {
          site: `${host}/@${target.handle}`,
          city: target.cityName,
        })}
      </p>
      <span className="pf-seal pf-ghost inv-seal-invited">{t("Invited")}</span>
    </div>
  );

  const existingHandle = visa?.handle && visa.handle !== target.handle ? visa.handle : "";
  const spread1RightFace = (
    <div className="pf-face pf-pg pf-me inv-pg">
      {!wide ? <p className="inv-mobile-greet">{t("Welcome, {name}", { name: firstName })}</p> : null}
      {holder.did !== undefined && authMode !== "signin" ? (
        <>
          <p className="pf-k">{words.passport("Passport")}</p>
          <div className="inv-holder-chip">
            <span className="inv-holder-sigil">
              <Contents>
                <Sigil value={holder.did} size={40} />
              </Contents>
            </span>
            <div className="inv-holder-meta">
              <span className="inv-holder-name">{holder.name || displayName}</span>
              <span className="inv-holder-sub">{existingHandle ? `@${existingHandle}` : `${host}/@${target.handle}`}</span>
            </div>
          </div>
          <p className="inv-note">
            {t("Bind @{handle} and its personal page in {city} to this Passport.", {
              handle: target.handle,
              city: target.cityName,
            })}
          </p>
          {err || visa?.error ? <p className="inv-err">{err || visa?.error}</p> : null}
          <div className="inv-actions">
            {existingHandle ? (
              <>
                <button type="button" className="inv-stamp-btn" disabled={busy || visa?.busy} onClick={() => void onStamp(false)}>
                  {busy ? t("Stamping…") : t("Accept & Switch to @{name}", { name: target.handle })}
                </button>
                <button type="button" className="inv-stamp-btn inv-plain" disabled={busy || visa?.busy} onClick={() => void onStamp(true)}>
                  {t("Accept Page, Keep @{handle}", { handle: existingHandle })}
                </button>
              </>
            ) : (
              <button type="button" className="inv-stamp-btn" disabled={busy || visa?.busy} onClick={() => void onStamp(false)}>
                {busy ? t("Stamping…") : t("Accept & Stamp Visa")}
              </button>
            )}
            <button type="button" className="inv-switch-link" onClick={() => setAuthMode("signin")}>
              {t("Use a different Passport")}
            </button>
          </div>
        </>
      ) : authMode === "signin" ? (
        <form onSubmit={(ev) => void onSignInSubmit(ev)} style={{ display: "contents" }}>
          <p className="pf-k">{words.kernel("Sign In")}</p>
          <div className="inv-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={way === "manager"}
              className={`inv-seg-btn${way === "manager" ? " is-on" : ""}`}
              onClick={() => setWay("manager")}
            >
              {words.kernel("Recovery key")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={way === "card"}
              className={`inv-seg-btn${way === "card" ? " is-on" : ""}`}
              onClick={() => setWay("card")}
            >
              {t("Recovery card")}
            </button>
          </div>
          {way === "manager" ? (
            <>
              <input
                className="pf-field"
                placeholder={t("@handle or did:zu:…")}
                value={accountInput}
                autoComplete="username"
                onChange={(ev) => setAccountInput(ev.target.value)}
              />
              <input
                className="pf-field"
                type="password"
                placeholder="p256:…"
                value={keyInput}
                autoComplete="current-password"
                onChange={(ev) => setKeyInput(ev.target.value)}
              />
            </>
          ) : (
            <label className="inv-upload">
              <input type="file" accept="image/*" onChange={(ev) => void onPickSheet(ev)} />
              {busy ? t("Reading card…") : t("Choose Recovery Card Image")}
            </label>
          )}
          {err ? <p className="inv-err">{err}</p> : null}
          <div className="inv-actions">
            {way === "manager" ? (
              <button type="submit" className="inv-stamp-btn" disabled={busy}>
                {busy ? t("Signing in…") : t("Sign In & Stamp Visa")}
              </button>
            ) : null}
            <button type="button" className="inv-switch-link" onClick={() => go("/receive/scan")}>
              {t("Scan from another signed-in device")}
            </button>
            <button
              type="button"
              className="inv-switch-link"
              onClick={() => {
                setErr("");
                setAuthMode("create");
              }}
            >
              {holder.did !== undefined ? t("Back to signed-in Passport") : t("New here? Create a Passport")}
            </button>
          </div>
        </form>
      ) : (
        <>
          <p className="pf-k">{t("Passport Key")}</p>
          <div className="inv-seg" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={way === "manager"}
              className={`inv-seg-btn${way === "manager" ? " is-on" : ""}`}
              onClick={() => setWay("manager")}
            >
              {t("Password manager")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={way === "card"}
              className={`inv-seg-btn${way === "card" ? " is-on" : ""}`}
              onClick={() => setWay("card")}
            >
              {t("Recovery card")}
            </button>
          </div>
          <p className="inv-note">{t("Save this key once—it signs you back in on any new device.")}</p>
          {way === "manager" ? (
            <div className="inv-key-box">
              <code className="inv-key-code">{draft ? groupedKey(draft.recoveryKey) : "…"}</code>
              <button type="button" className={`inv-sub-btn${copied ? " is-done" : ""}`} disabled={!draft} onClick={() => void onCopyKey()}>
                {copied ? t("Copied ✓") : t("Copy Backup Key")}
              </button>
            </div>
          ) : (
            <div className="inv-key-box">
              <span className="inv-note" style={{ marginTop: 0 }}>
                {`${target.cityName} · @${target.handle}.png`}
              </span>
              <button
                type="button"
                className={`inv-sub-btn${cardSaved ? " is-done" : ""}`}
                disabled={!draft || busy}
                onClick={() => void onSaveCard()}
              >
                {cardSaved ? t("Saved ✓") : t("Save Recovery Card")}
              </button>
            </div>
          )}
          {err || visa?.error ? <p className="inv-err">{err || visa?.error}</p> : null}
          <div className="inv-actions">
            <button type="button" className="inv-stamp-btn" disabled={!savedKey || busy || !draft} onClick={() => void onStamp(false)}>
              {busy ? t("Stamping…") : t("Accept & Stamp Visa")}
            </button>
            <button
              type="button"
              className="inv-switch-link"
              onClick={() => {
                setErr("");
                setAuthMode("signin");
              }}
            >
              {t("Already have a Passport? Sign in")}
            </button>
          </div>
        </>
      )}
    </div>
  );

  const spread2LeftFace = (
    <div className="pf-face pf-pg pf-me">
      <p className="pf-k">{t("Holder")}</p>
      <span className="pf-photo">
        <Contents>
          <Sigil value={activeDid} size={84} />
        </Contents>
      </span>
      <h3>{displayName}</h3>
      <p className="pf-hdl">@{shownHandle}</p>
      <dl className="pf-facts">
        <div>
          <dt>{words.passport("Visa")}</dt>
          <dd>{fmt.number(Math.max(1, visasCount))}</dd>
        </div>
      </dl>
      <div className="pf-foot" />
      <MrzLine did={activeDid} />
    </div>
  );

  const spread2RightFace = (
    <div className="pf-face pf-pg pf-resident" style={{ "--h": pageHue } as CSSProperties}>
      <p className="pf-k">
        {words.passport("Visa")}
        <span className="pf-here">{words.passport("You’re here")}</span>
      </p>
      <span className="pf-mark">
        <Contents>
          <Sigil value={target.city} size={62} />
        </Contents>
      </span>
      <h3>{target.cityName}</h3>
      <p className="pf-hdl">{`${host}/@${shownHandle}`}</p>
      <div className="pf-span pf-open">
        <i className="pf-line" />
        <div className="pf-ends">
          <span>{t("Since {date}", { date: fmt.date(Date.now()) })}</span>
          <span>{t("Ongoing")}</span>
        </div>
      </div>
      <span className={`pf-seal${stamped ? " pf-thunk" : ""}`}>
        {visa?.coordinator ? words.passport("Coordinator") : words.passport("Resident")}
      </span>
    </div>
  );

  const leaves = wide
    ? [
        { key: "cover", front: coverFace, back: <div className="pf-face pf-ep">{spread1LeftFace}</div> },
        { key: "auth", front: spread1RightFace, back: spread2LeftFace },
        { key: "visa", front: spread2RightFace, back: <div className="pf-face pf-bk" /> },
      ]
    : [
        { key: "cover", front: coverFace, back: undefined },
        { key: "auth", front: spread1RightFace, back: undefined },
        { key: "visa", front: spread2RightFace, back: undefined },
      ];

  return (
    <div className="inv-stage">
      {stage !== "invite" ? (
        <div className={`inv-garden-host${stage === "passport" ? " is-blurred" : ""}`}>
          {renderGarden(target.handle)}
          <div className="inv-garden-placeholder">
            <div className="inv-placeholder-sheet">
              <span className="inv-card-sigil">
                <Contents>
                  <Sigil value={target.city} size={44} />
                </Contents>
              </span>
              <p className="inv-card-kicker">{`${target.cityName} · Garden`}</p>
              <h2 className="inv-card-title">{displayName}</h2>
              <span className="inv-placeholder-url">{`${host}/@${target.handle}`}</span>
              <p className="inv-card-copy">
                {t("This personal page is reserved for you in {city}. Accept your invitation below to bind it to your Passport.", {
                  city: target.cityName,
                })}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      {stage === "invite" ? (
        <div className="inv-act1">
          <canvas className="inv-canvas" ref={canvasRef} />
          <div className={`inv-card${flying ? " is-flying" : ""}`}>
            <span className="inv-card-sigil">
              <Contents>
                <Sigil value={target.city} size={44} />
              </Contents>
            </span>
            <p className="inv-card-kicker">{`${target.cityName} · ${t("Invitation")}`}</p>
            <h2 className="inv-card-title">{displayName}</h2>
            <p className="inv-card-copy">
              {t("A place in the city—and a personal page at @{handle}—have been prepared for you.", {
                handle: target.handle,
              })}
            </p>
            {target.inviter !== "" ? (
              <p className="inv-card-from">{words.passport("{name} invites you", { name: target.inviter })}</p>
            ) : null}
            <button type="button" className="inv-cta" onClick={onSeePage}>
              <span>{t("See Your Page")}</span>
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </div>
      ) : null}

      {stage === "garden" ? (
        <>
          <button type="button" className="inv-top-pill" onClick={() => setStage("invite")}>
            <span aria-hidden="true">←</span>
            <span>{t("Invitation")}</span>
          </button>
          <button type="button" className="pf-peek" ref={peekRef} onClick={onAcceptPeek}>
            <i className="pf-emb pf-peek-crest" aria-hidden="true" />
            <span className="pf-peek-url">
              <span className="pf-peek-host">{`${host}/`}</span>
              <span>{`@${target.handle}`}</span>
            </span>
            <span className="pf-peek-cta">{t("Accept Invite")}</span>
          </button>
        </>
      ) : null}

      {stage === "passport" ? (
        <div className="inv-passport-layer">
          <div className="inv-scrim" />
          {!stamped ? (
            <button type="button" className="inv-top-pill" onClick={() => setStage("garden")}>
              <span aria-hidden="true">←</span>
              <span>{`@${target.handle}`}</span>
            </button>
          ) : null}
          <div className="inv-book-wrap" ref={bookWrapRef}>
            {/* biome-ignore lint/a11y/useSemanticElements: a booklet of leaves, not a form's fieldset */}
            <div
              className="pf-book"
              ref={bookElRef}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: the booklet takes the arrow keys
              tabIndex={0}
              role="group"
              aria-label={t("Passport, turn pages left or right")}
              data-last={stamped ? 2 : 1}
            >
              {wide ? <i className="pf-ground" /> : null}
              <div className="pf-board">{wide ? <i className="pf-emb" /> : null}</div>
              {leaves.map((leaf, i) => (
                <div className={i === 0 ? "pf-leaf pf-cvl" : "pf-leaf"} key={leaf.key}>
                  <div className="pf-flat pf-ff">
                    {leaf.front}
                    <i className="pf-cast" />
                  </div>
                  {leaf.back === undefined ? null : (
                    <div className="pf-flat pf-fb">
                      {leaf.back}
                      <i className="pf-cast" />
                    </div>
                  )}
                  <div className="pf-segs" />
                </div>
              ))}
              <i className="pf-gutter" />
            </div>
          </div>
          {stamped && at >= 2 ? (
            <div className="inv-enter-bar">
              <p className="inv-enter-caption">{t("Welcome home, {name}.", { name: firstName })}</p>
              <button type="button" className="inv-enter-btn" onClick={() => (enterCity ? enterCity("/") : go("/", { replace: true }))}>
                <span>{t("Enter {city}", { city: target.cityName })}</span>
                <span aria-hidden="true">→</span>
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
