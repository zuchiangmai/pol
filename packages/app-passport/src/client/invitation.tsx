import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import {
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { HeldVisaInvite, Holder, VisaPage } from "../model.ts";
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
  readonly claim: (city: string, keep?: boolean) => Promise<void>;
  readonly go: (path: string, options?: { readonly replace?: boolean }) => void;
  readonly words: PassportWords;
  readonly t: (key: string, values?: Record<string, string | number>) => string;
}

interface AstroTick {
  readonly idx: number;
  readonly x1: string;
  readonly y1: string;
  readonly x2: string;
  readonly y2: string;
  readonly major: boolean;
}

const ASTRO_TICKS: readonly AstroTick[] = Array.from({ length: 72 }, (_, idx) => {
  const a = (idx * 5 * Math.PI) / 180;
  const major = idx % 6 === 0;
  const r1 = 212;
  const r2 = major ? 225 : 218;
  return {
    idx,
    x1: (228 + Math.cos(a) * r1).toFixed(2),
    y1: (228 + Math.sin(a) * r1).toFixed(2),
    x2: (228 + Math.cos(a) * r2).toFixed(2),
    y2: (228 + Math.sin(a) * r2).toFixed(2),
    major,
  };
});

function TempleGlyph({ className }: { readonly className?: string }): ReactNode {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
      <path d="M4.5 10L12 5l7.5 5H4.5z" strokeLinejoin="round" />
      <path d="M7.2 10v7.5M10.4 10v7.5M13.6 10v7.5M16.8 10v7.5" strokeLinecap="round" />
      <path d="M5 17.8h14" strokeLinecap="round" />
    </svg>
  );
}

function AstrolabeCrestIcon({ className }: { readonly className?: string }): ReactNode {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="16" cy="16" r="13" strokeDasharray="3 2.5" />
      <path d="M10 21V13M14 21V13M18 21V13M22 21V13M8.5 12.5h15L16 7.5z" strokeLinejoin="round" />
      <path d="M8.5 21h15" strokeLinecap="round" />
    </svg>
  );
}

function CoverTholosCrest({ className }: { readonly className?: string }): ReactNode {
  return (
    <svg className={className} viewBox="0 0 132 132" fill="none" stroke="currentColor" aria-hidden="true">
      <circle cx="66" cy="66" r="56" strokeWidth="1.2" strokeDasharray="4 4" opacity="0.62" />
      <circle cx="66" cy="66" r="46" strokeWidth="1.5" opacity="0.9" />
      <circle cx="66" cy="66" r="41" strokeWidth="0.9" opacity="0.4" />
      <path d="M40 55L66 39l26 16H40z" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M47 55v24M59.5 55v24M72.5 55v24M85 55v24" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M41 79.5h50M37 84.5h58" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function CityCrestBadge(): ReactNode {
  return (
    <span className="inv-city-badge" aria-hidden="true">
      <svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <rect width="48" height="48" rx="11" className="inv-city-badge-bg" />
        <rect x="9" y="10" width="7" height="7" rx="1.6" className="inv-city-badge-ivory" />
        <rect x="18" y="10" width="7" height="7" rx="1.6" className="inv-city-badge-gold" />
        <rect x="27" y="10" width="12" height="7" rx="1.6" className="inv-city-badge-ivory" />
        <rect x="9" y="19" width="7" height="7" rx="1.6" className="inv-city-badge-gold" />
        <rect x="32" y="19" width="7" height="7" rx="1.6" className="inv-city-badge-gold" />
        <rect x="20.5" y="21" width="7" height="7" rx="1.6" className="inv-city-badge-ivory" />
        <rect x="15" y="30" width="7" height="7" rx="1.6" className="inv-city-badge-gold" />
        <rect x="24" y="30" width="9" height="7" rx="1.6" className="inv-city-badge-ivory" />
        <rect x="20.5" y="39" width="7" height="6" rx="1.4" className="inv-city-badge-ivory" />
      </svg>
    </span>
  );
}

function ArrowRightIcon(): ReactNode {
  return (
    <svg className="inv-arrow-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.85" aria-hidden="true">
      <path d="M3.5 8h9M8.5 4l4 4-4 4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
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
  const head = (clean.split(",")[0] ?? clean).trim();
  return head.split(/\s+/)[0] || head;
}

function MrzLine({ did }: { readonly did: string }): ReactNode {
  const up = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "<");
  const id = up(did.replace(/^did:zu:/, ""));
  return (
    <p className="pf-mrz inv-mrz" aria-hidden="true">
      {`P<ZU<${id.slice(0, 31)}`.padEnd(38, "<")}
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
  calm: _calm,
}: InvitationViewProps): ReactNode {
  const [latched, setLatched] = useState<HeldVisaInvite | null>(held);
  if (held && latched !== held) setLatched(held);

  const target = held ?? latched;
  const [stage, setStage] = useState<Stage>(() => (wantsPassportStage(search) ? "passport" : "invite"));
  const [prevSearch, setPrevSearch] = useState(search);
  if (prevSearch !== search) {
    setPrevSearch(search);
    if (wantsPassportStage(search)) setStage("passport");
  }
  const [flying, setFlying] = useState(false);
  const [portalState, setPortalState] = useState<"idle" | "expand" | "fade">("idle");
  const [portalOrigin, setPortalOrigin] = useState<{ readonly x: number; readonly y: number }>({ x: 50, y: 34 });
  const [alidadeDeg, setAlidadeDeg] = useState(28);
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
  const astroCoreRef = useRef<HTMLDivElement>(null);
  const islandRef = useRef<IslandController | undefined>(undefined);
  const flyingRef = useRef(false);
  const portalTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const peekRef = useRef<HTMLButtonElement>(null);
  const fromRectRef = useRef<ScreenRect | undefined>(undefined);
  const bookWrapRef = useRef<HTMLDivElement>(null);
  const bookElRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<Book | undefined>(undefined);
  const stampedTurnedRef = useRef(false);

  useEffect(() => {
    if (!target) go("/passport", { replace: true });
  }, [target, go]);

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
    return () => {
      if (portalTimerRef.current !== undefined) clearTimeout(portalTimerRef.current);
    };
  }, []);

  const triggerEnterGarden = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (stage !== "invite" || !target || !canvasRef.current || !mountIsland) return;
    const ctrl = mountIsland(canvasRef.current, {
      cityDid: target.city,
      cityName: target.cityName,
      handle: target.handle,
      onAlidadeAngle: (deg) => setAlidadeDeg(deg),
      onRequestEnter: () => triggerEnterGarden.current(),
      onPortalPoint: (xPct, yPct) => {
        setPortalOrigin({ x: xPct, y: yPct });
        setPortalState("expand");
      },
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
      ceremony: true,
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

    const delay = 360;
    const timer = setTimeout(openCover, delay);
    return () => {
      clearTimeout(timer);
      made.destroy();
      bookRef.current = undefined;
    };
  }, [stage, wide, animateFromRect, stamped]);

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

  const onAstroPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const core = astroCoreRef.current;
    if (!core) return;
    const r = core.getBoundingClientRect();
    const ang = (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI + 90;
    core.style.setProperty("--inv-glint-ang", `${ang.toFixed(1)}deg`);
  };

  const onSeePage = (): void => {
    if (flyingRef.current) return;
    flyingRef.current = true;
    setFlying(true);
    if (islandRef.current) {
      islandRef.current.flyToCourtyard(() => {
        flyingRef.current = false;
        setFlying(false);
        setStage("garden");
        setPortalState((prev) => {
          if (prev === "idle") return "idle";
          if (portalTimerRef.current !== undefined) clearTimeout(portalTimerRef.current);
          portalTimerRef.current = setTimeout(() => setPortalState("idle"), 380);
          return "fade";
        });
      });
    } else {
      flyingRef.current = false;
      setFlying(false);
      setStage("garden");
    }
  };
  triggerEnterGarden.current = onSeePage;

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
    <div className="pf-face pf-cv inv-cv">
      <i className="pf-cv-glint" aria-hidden="true" />
      <span className="pf-zu inv-zu">ZUZALU</span>
      <CoverTholosCrest className="inv-cover-crest" />
      <div className="inv-cv-foot">
        <span className="inv-cv-holder">{displayName}</span>
        <span className="inv-cv-sub">{words.passport("Passport")}</span>
      </div>
    </div>
  );

  const spread1LeftFace = (
    <div className="pf-face pf-pg pf-me inv-pg inv-pg-welcome">
      <p className="pf-k inv-k">
        <span>{t("Invitation")}</span>
        <span className="inv-k-meta">{target.cityName}</span>
      </p>
      <div className="inv-pg-top">
        <CityCrestBadge />
        <h3 className="inv-h3">{t("Welcome, {name}", { name: firstName })}</h3>
        <p className="inv-pg-body">
          {t("Your personal page at {site} and your resident pass for {city} are ready whenever you are.", {
            site: `${host}/@${target.handle}`,
            city: target.cityName,
          })}
        </p>
      </div>
      <div className="inv-pg-foot">
        <span className="inv-seal-pill inv-seal-invited">{t("Invited")}</span>
        <span className="inv-pn">1</span>
      </div>
    </div>
  );

  const existingHandle = visa?.handle && visa.handle !== target.handle ? visa.handle : "";
  const spread1RightFace = (
    <div className="pf-face pf-pg pf-me inv-pg">
      {holder.did !== undefined && authMode !== "signin" ? (
        <>
          <p className="pf-k inv-k">
            <span>{words.passport("Passport")}</span>
            {!wide ? <span className="inv-mobile-badge">{`@${target.handle}`}</span> : null}
          </p>
          <div className="inv-pg-top">
            {!wide ? <p className="inv-mobile-greet">{t("Welcome, {name}", { name: firstName })}</p> : null}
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
          </div>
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
          <p className="pf-k inv-k">
            <span>{words.kernel("Sign In")}</span>
            {!wide ? <span className="inv-mobile-badge">{`@${target.handle}`}</span> : null}
          </p>
          <div className="inv-pg-top">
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
              <div className="inv-fields">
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
              </div>
            ) : (
              <label className="inv-upload">
                <input type="file" accept="image/*" onChange={(ev) => void onPickSheet(ev)} />
                {busy ? t("Reading card…") : t("Choose Recovery Card Image")}
              </label>
            )}
            {err ? <p className="inv-err">{err}</p> : null}
          </div>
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
          <p className="pf-k inv-k">
            <span>{t("Passport Key")}</span>
            {!wide ? <span className="inv-mobile-badge">{`@${target.handle}`}</span> : null}
          </p>
          <div className="inv-pg-top">
            {!wide ? <p className="inv-mobile-greet">{t("Welcome, {name}", { name: firstName })}</p> : null}
            <p className="inv-note inv-note-lead">
              {t("Your Passport stays privately on this device—no password needed. Save a backup key once so you can always sign back in.")}
            </p>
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
            {way === "manager" ? (
              <>
                <div className="inv-key-box">
                  <code className="inv-key-code">{draft ? groupedKey(draft.recoveryKey) : "…"}</code>
                </div>
                <button
                  type="button"
                  className={`inv-sub-btn${copied ? " is-done" : ""}`}
                  disabled={!draft}
                  onClick={() => void onCopyKey()}
                >
                  {copied ? t("Copied ✓") : t("Copy Backup Key")}
                </button>
              </>
            ) : (
              <>
                <div className="inv-key-box">
                  <span className="inv-key-file">{`${target.cityName} · @${target.handle}.png`}</span>
                </div>
                <button
                  type="button"
                  className={`inv-sub-btn${cardSaved ? " is-done" : ""}`}
                  disabled={!draft || busy}
                  onClick={() => void onSaveCard()}
                >
                  {cardSaved ? t("Saved ✓") : t("Save Recovery Card")}
                </button>
              </>
            )}
            {err || visa?.error ? <p className="inv-err">{err || visa?.error}</p> : null}
          </div>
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
    <div className="pf-face pf-pg pf-me inv-pg">
      <p className="pf-k inv-k">
        <span>{t("Holder")}</span>
      </p>
      <div className="inv-pg-top">
        <span className="inv-photo-frame">
          <Contents>
            <Sigil value={activeDid} size={64} />
          </Contents>
        </span>
        <h3 className="inv-h3">{displayName}</h3>
        <p className="inv-hdl">@{shownHandle}</p>
        <dl className="inv-facts">
          <div>
            <dt>{words.passport("Visa")}</dt>
            <dd>{fmt.number(Math.max(1, visasCount))}</dd>
          </div>
        </dl>
      </div>
      <MrzLine did={activeDid} />
    </div>
  );

  const spread2RightFace = (
    <div className="pf-face pf-pg pf-me inv-pg">
      <p className="pf-k inv-k">
        <span>{words.passport("Visa")}</span>
        <span className="inv-here-pill">{words.passport("You’re here")}</span>
      </p>
      <div className="inv-pg-top">
        <CityCrestBadge />
        <h3 className="inv-h3">{target.cityName}</h3>
        <p className="inv-hdl">{`${host}/@${shownHandle}`}</p>
        <div className="inv-span">
          <i className="inv-span-line" />
          <div className="inv-span-ends">
            <span>{t("Since {date}", { date: fmt.date(Date.now()) })}</span>
            <span>{visa?.coordinator ? words.passport("Coordinator") : words.passport("Resident")}</span>
          </div>
        </div>
      </div>
      <div className="inv-pg-foot">
        <span className={`pf-seal inv-seal-resident${stamped ? " pf-thunk" : ""}`}>
          {visa?.coordinator ? words.passport("Coordinator") : words.passport("Resident")}
        </span>
        <span className="inv-pn">3</span>
      </div>
    </div>
  );

  const leaves = wide
    ? [
        { key: "cover", front: coverFace, back: <div className="pf-face pf-ep inv-ep-frame">{spread1LeftFace}</div> },
        { key: "auth", front: spread1RightFace, back: spread2LeftFace },
        { key: "visa", front: spread2RightFace, back: <div className="pf-face pf-bk" /> },
      ]
    : [
        { key: "cover", front: coverFace, back: undefined },
        { key: "auth", front: spread1RightFace, back: undefined },
        { key: "visa", front: spread2RightFace, back: undefined },
      ];

  return (
    <div className="inv-stage" onPointerMove={stage === "invite" ? onAstroPointerMove : undefined}>
      {stage !== "invite" || flying ? (
        <div className={`inv-garden-host${stage === "passport" ? " is-blurred" : ""}`}>
          {renderGarden(target.handle)}
          <div className="inv-garden-placeholder">
            <div className="inv-placeholder-sheet">
              <AstrolabeCrestIcon className="inv-astro-crest" />
              <p className="inv-astro-kicker">{`${target.cityName} · Garden`}</p>
              <h2 className="inv-card-title">{displayName}</h2>
              <span className="inv-placeholder-url">{`${host}/@${target.handle}`}</span>
              <p className="inv-placeholder-copy">
                {t("This personal page is reserved for you in {city}. Accept your invitation below to bind it to your Passport.", {
                  city: target.cityName,
                })}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div
        className={`inv-portal-iris${portalState === "expand" ? " is-expanding" : portalState === "fade" ? " is-expanding is-fading" : ""}`}
        style={{ "--inv-px": `${portalOrigin.x.toFixed(1)}%`, "--inv-py": `${portalOrigin.y.toFixed(1)}%` } as CSSProperties}
        aria-hidden="true"
      />

      {stage === "invite" ? (
        <div className="inv-act1">
          <canvas className="inv-canvas" ref={canvasRef} />
          <div className="inv-paper-grain" aria-hidden="true" />
          <div className={`inv-astro-stage${flying ? " is-flying" : ""}`}>
            <svg className="inv-astro-svg" viewBox="0 0 456 456" aria-hidden="true">
              <g className="inv-astro-ring-outer">
                {ASTRO_TICKS.map((tk) => (
                  <line
                    key={tk.idx}
                    x1={tk.x1}
                    y1={tk.y1}
                    x2={tk.x2}
                    y2={tk.y2}
                    className={tk.major ? "inv-tick-major" : "inv-tick-minor"}
                  />
                ))}
              </g>
              <g className="inv-astro-ring-mid">
                <circle cx="228" cy="228" r="198" className="inv-orb-track" />
                <circle cx="228" cy="30" r="4" className="inv-orb-gold" />
                <circle cx="400" cy="327" r="3.5" className="inv-orb-forest" />
                <circle cx="56" cy="327" r="3.5" className="inv-orb-gold" />
              </g>
              <g className="inv-astro-alidade" style={{ transform: `rotate(${alidadeDeg.toFixed(1)}deg)` } as CSSProperties}>
                <circle cx="228" cy="228" r="175" className="inv-alidade-track" />
                <line x1="228" y1="36" x2="228" y2="56" className="inv-alidade-needle" />
                <polygon points="228,24 223,35 233,35" className="inv-orb-gold" />
              </g>
            </svg>

            <div className="inv-astro-core" ref={astroCoreRef}>
              <AstrolabeCrestIcon className="inv-astro-crest" />
              <p className="inv-astro-kicker">{t("You’re invited to {city}", { city: target.cityName })}</p>
              <h1 className="inv-card-title">{displayName}</h1>
              <span className="inv-handle-pill">
                <i className="inv-handle-dot" aria-hidden="true" />
                <span>{`@${target.handle}`}</span>
              </span>
              <button type="button" className="inv-cta" onClick={onSeePage}>
                <span>{t("Open Garden")}</span>
                <ArrowRightIcon />
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {stage === "garden" ? (
        <button type="button" className="pf-peek" ref={peekRef} onClick={onAcceptPeek}>
          <span className="pf-peek-emblem" aria-hidden="true">
            <TempleGlyph className="pf-peek-temple" />
          </span>
          <span className="pf-peek-url">{`${host}/@${target.handle}`}</span>
          <span className="pf-peek-cta">{t("Accept Invite")}</span>
        </button>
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
              <div className="pf-board" />
              <i className={`pf-ribbon ${at >= 2 ? "pf-behind" : "pf-ahead"}`} aria-hidden="true" />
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
          <div className="inv-dots" aria-hidden="true">
            <i className={`inv-dot${at === 0 ? " is-on" : ""}`} />
            <i className={`inv-dot${at === 1 ? " is-on" : ""}`} />
            <i className="inv-dot-sep" />
            <i className={`inv-dot${at >= 2 ? " is-on" : ""}`} />
          </div>
          {at === 0 && !stamped ? <p className="inv-cover-tip">{t("Tap your Passport to open")}</p> : null}
          {stamped && at >= 2 ? (
            <div className="inv-enter-bar">
              <p className="inv-enter-caption">{t("Welcome home, {name}.", { name: firstName })}</p>
              <button type="button" className="inv-enter-btn" onClick={() => (enterCity ? enterCity("/") : go("/", { replace: true }))}>
                <span>{t("Enter {city}", { city: target.cityName })}</span>
                <ArrowRightIcon />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
