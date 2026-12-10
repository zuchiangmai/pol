import { type ActionOutcome, recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Qr } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Unsent } from "@pol/ui-kit/unsent";
import { Copy, Sparkles, Upload } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type {
  PoapClaimOutput,
  PoapDrawArtOutput,
  PoapDropMutationOutput,
  PoapGrantOutput,
  PoapRemoveOutput,
  PoapRevokeOutput,
  PoapUploadImageOutput,
} from "../commands.ts";
import {
  POAP_ABOUT_MAX,
  POAP_PROMPT_MAX,
  POAP_SECRET_MAX,
  POAP_TITLE_MAX,
  type PoapDrop,
  type PoapDropDraft,
  type PoapFrame,
  type PoapImage,
  type PoapMode,
  type PoapPictureInput,
  type PoapSnap,
} from "../model.ts";
import { Keepsake, poapHue, stampDate } from "./keepsake.tsx";
import "./poap.css";
import type { PoapStoreProps, PoapTab } from "./store.ts";

export interface PoapDevice {
  publicUrl(path: string): string;
  copyText(text: string): Promise<boolean>;
  readImage(file: File): Promise<PoapPictureInput>;
  query(key: string): string;
}

export interface PoapFace extends PoapDevice {
  readonly hooks: { readonly poap: Source<PoapSnap> };
  readonly issue: (draft: PoapDropDraft) => Promise<ActionOutcome<PoapDropMutationOutput>>;
  readonly update: (dropId: string, draft: PoapDropDraft) => Promise<ActionOutcome<PoapDropMutationOutput>>;
  readonly remove: (dropId: string) => Promise<ActionOutcome<PoapRemoveOutput>>;
  readonly claim: (dropId: string, secret?: string) => Promise<ActionOutcome<PoapClaimOutput>>;
  readonly grant: (dropId: string, who: string, note?: string) => Promise<ActionOutcome<PoapGrantOutput>>;
  readonly revoke: (dropId: string, who: string) => Promise<ActionOutcome<PoapRevokeOutput>>;
  readonly uploadImage: (picture: PoapPictureInput) => Promise<ActionOutcome<PoapUploadImageOutput>>;
  readonly drawArt: (prompt: string) => Promise<ActionOutcome<PoapDrawArtOutput>>;
}

type PoapProps = MainProps<PoapFace, "poap"> & PoapStoreProps;

function DropVisual({
  frame,
  image,
  title,
  cityName,
  id,
  at,
  off,
  size = "",
  useFile,
}: {
  readonly frame: PoapFrame;
  readonly image: PoapImage | null;
  readonly title: string;
  readonly cityName: string;
  readonly id: string;
  readonly at: number;
  readonly off: boolean;
  readonly size?: "" | "sm";
  readonly useFile: PoapProps["useFile"];
}): ReactNode {
  const src = useFile(image?.cid ?? "", image?.type ?? "") ?? "";
  const dt = stampDate(at);
  return (
    <Keepsake
      frame={frame}
      src={src}
      band={cityName}
      no={dt.short}
      off={off}
      size={size}
      date={{ place: cityName, title: title || "POAP", date: dt.full, h: poapHue(id || title || "poap") }}
    />
  );
}

export function PoapPage(props: PoapProps): ReactNode {
  const { sub = "", usePoap, useStore, actions, useApps, renderFactorySlot, go, t } = props;
  const snap = usePoap((s) => s);
  const tab = useStore((s) => s.tab);
  const title = useApps((apps) => apps.find((a) => a.name === "poap")?.title ?? t("POAP"));
  const parts = sub.split("/").filter(Boolean);
  const routeKind = parts[0] ?? "";
  const routeArg = parts[1] ? decodeURIComponent(parts[1]) : "";
  const dropCodes = useMemo(() => recordCodeMap(snap.drops.map((d) => d.id)), [snap.drops]);
  const evCodes = useMemo(() => recordCodeMap(snap.events.map((e) => e.id)), [snap.events]);
  const resolvedDrop = useMemo(
    () =>
      routeArg
        ? (snap.drops.find((d) => d.id === routeArg) ??
          resolveRecordSlug(
            routeArg,
            snap.drops,
            (d) => d.id,
            (d) => d.title,
            dropCodes,
          ))
        : undefined,
    [routeArg, snap.drops, dropCodes],
  );
  const rawEvent = routeKind === "new" ? props.query("event") : "";
  const resolvedInitialEvent = useMemo(
    () =>
      rawEvent
        ? (snap.events.find((e) => e.id === rawEvent)?.id ??
          resolveRecordSlug(
            rawEvent,
            snap.events,
            (e) => e.id,
            (e) => e.title,
            evCodes,
          )?.id ??
          rawEvent)
        : "",
    [rawEvent, snap.events, evCodes],
  );
  const isClaim = routeKind === "claim" && Boolean(routeArg);
  const isSubRoute = isClaim || routeKind === "new" || (routeKind === "studio" && Boolean(routeArg));
  const subTitle = isClaim
    ? resolvedDrop?.title || t("POAP Claim")
    : routeKind === "new"
      ? t("New POAP")
      : routeKind === "studio" && routeArg
        ? resolvedDrop?.title || t("Issue")
        : undefined;

  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={
        isSubRoute
          ? { label: t("Back"), go: () => (props.up ? props.up("/poap") : go("/poap")) }
          : { label: t("Back to Desk"), go: () => go("/") }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      picture: { app: { icon: "p-seal", color: "clay" } },
      ...(isSubRoute ? { goBack: "/poap" } : {}),
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});

  useEffect(() => {
    if (routeKind === "new") {
      actions.setEditing("");
      actions.setTab("studio");
    } else if (routeKind === "studio" && routeArg) {
      actions.setEditing(resolvedDrop?.id ?? routeArg);
      actions.setTab("studio");
    }
  }, [routeKind, routeArg, resolvedDrop?.id, actions]);

  return (
    <div className="frame poap-frame">
      {bar}
      {line}
      <main className="poap-main">
        {routeKind === "claim" && routeArg ? (
          !snap.loaded ? (
            <section className="poap-panel">
              <SectionSkeleton variant="reader" label={subTitle ?? title} />
            </section>
          ) : (
            <ClaimView props={props} snap={snap} dropId={resolvedDrop?.id ?? routeArg} evCodes={evCodes} />
          )
        ) : (
          <Workbench props={props} snap={snap} tab={tab} initialEvent={resolvedInitialEvent} dropCodes={dropCodes} evCodes={evCodes} />
        )}
      </main>
    </div>
  );
}

function ClaimView({
  props,
  snap,
  dropId,
  evCodes,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly dropId: string;
  readonly evCodes: ReadonlyMap<string, string>;
}): ReactNode {
  const { claim, go, query, toast, t, useFile } = props;
  const drop = snap.drops.find((d) => d.id === dropId);
  const [code, setCode] = useState(() => query("s"));
  const [busy, setBusy] = useState(false);

  if (!drop) {
    return (
      <section className="poap-panel">
        <h2>{t("POAP not found")}</h2>
      </section>
    );
  }

  const runClaim = async (): Promise<void> => {
    setBusy(true);
    const res = await claim(drop.id, code);
    if (res.ok) toast(t("POAP claimed"));
    else toast(res.error.messageKey, true);
    setBusy(false);
  };

  return (
    <section className="poap-panel">
      <div className="poap-preview-stage">
        <DropVisual
          frame={drop.frame}
          image={drop.image}
          title={drop.title}
          cityName={snap.city?.name ?? ""}
          id={drop.id}
          at={drop.eventStart || drop.at}
          off={!drop.owned}
          useFile={useFile}
        />
        <h2>{drop.title}</h2>
        {drop.about ? <p className="poap-meta">{drop.about}</p> : null}
        {drop.eventTitle ? <p className="poap-meta">{t("Linked event: {title}", { title: drop.eventTitle })}</p> : null}
      </div>
      {drop.owned ? (
        <div className="poap-actions">
          <span className="poap-pill ok">{t("You hold this POAP")}</span>
        </div>
      ) : drop.mode === "secret" ? (
        <div className="poap-claim-row">
          <input
            className="poap-input"
            value={code}
            placeholder={t("Enter venue secret")}
            aria-label={t("Enter venue secret")}
            onChange={(e) => setCode(e.target.value)}
          />
          <Button variant="primary" disabled={busy} onClick={() => void runClaim()}>
            {t("Claim now")}
          </Button>
        </div>
      ) : drop.mode === "checkin" ? (
        <div className="poap-actions">
          <Button variant="primary" disabled={busy || !drop.eligible} onClick={() => void runClaim()}>
            {drop.eligible ? t("Check-in verified — Claim now") : t("Complete event check-in first")}
          </Button>
          {drop.event ? (
            <Button variant="ghost" onClick={() => go(`/events/${recordSlug(drop.event, drop.eventTitle || "", evCodes)}`)}>
              {t("Open event")}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="poap-meta">{t("This POAP is distributed by manual airdrop. Contact the issuer.")}</p>
      )}
    </section>
  );
}

function Workbench({
  props,
  snap,
  tab,
  initialEvent,
  dropCodes,
  evCodes,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly tab: PoapTab;
  readonly initialEvent: string;
  readonly dropCodes: ReadonlyMap<string, string>;
  readonly evCodes: ReadonlyMap<string, string>;
}): ReactNode {
  const { actions, t } = props;
  const mine = useMemo(() => snap.drops.filter((d) => d.owned), [snap.drops]);
  const tabs: readonly [PoapTab, string][] = [
    ["mine", t("My POAPs ({n})", { n: mine.length })],
    ["all", t("All in City ({n})", { n: snap.drops.length })],
    ["studio", t("Issue")],
  ];

  return (
    <>
      <div className="poap-top">
        <div className="poap-tabs" role="tablist" aria-label={t("POAP views")}>
          {tabs.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`poap-tab${tab === key ? " on" : ""}`}
              onClick={() => {
                actions.setTab(key);
                if (key !== "studio" && props.sub) props.go("/poap", { replace: true });
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <Button
          variant="primary"
          onClick={() => {
            actions.setEditing("");
            actions.setTab("studio");
          }}
        >
          {t("New POAP")}
        </Button>
      </div>
      {!snap.loaded ? (
        <SectionSkeleton variant="cards" rows={3} label={t("POAP views")} />
      ) : tab === "studio" ? (
        <StudioView props={props} snap={snap} initialEvent={initialEvent} dropCodes={dropCodes} />
      ) : (
        <DropList
          props={props}
          snap={snap}
          drops={tab === "mine" ? mine : snap.drops}
          evCodes={evCodes}
          emptyText={tab === "mine" ? t("No POAPs claimed yet") : t("No POAPs issued in this city yet")}
        />
      )}
    </>
  );
}

function DropList({
  props,
  snap,
  drops,
  evCodes,
  emptyText,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly drops: readonly PoapDrop[];
  readonly evCodes: ReadonlyMap<string, string>;
  readonly emptyText: string;
}): ReactNode {
  const { actions, claim, go, toast, t, useFile } = props;
  const [codes, setCodes] = useState<Readonly<Record<string, string>>>({});
  const [busyId, setBusyId] = useState("");

  if (drops.length === 0) return <p className="poap-empty">{emptyText}</p>;

  const doClaim = async (drop: PoapDrop): Promise<void> => {
    setBusyId(drop.id);
    const res = await claim(drop.id, codes[drop.id] ?? "");
    if (res.ok) toast(t("POAP claimed"));
    else toast(res.error.messageKey, true);
    setBusyId("");
  };

  return (
    <div className="poap-grid">
      {drops.map((drop) => (
        <article key={drop.id} className="poap-card">
          <div className="poap-card-head">
            <DropVisual
              frame={drop.frame}
              image={drop.image}
              title={drop.title}
              cityName={snap.city?.name ?? ""}
              id={drop.id}
              at={drop.eventStart || drop.at}
              off={!drop.owned}
              size="sm"
              useFile={useFile}
            />
            <div className="poap-card-body">
              <h3>{drop.title}</h3>
              {drop.about ? <p className="poap-meta">{drop.about}</p> : null}
              <p className="poap-meta">
                {drop.eventTitle ? t("Event: {title}", { title: drop.eventTitle }) : t("City POAP")}
                {" · "}
                {t("{n} issued", { n: drop.count })}
              </p>
              <div className="poap-pills">
                {drop.owned ? <span className="poap-pill ok">{t("Owned")}</span> : null}
                <Unsent pending={drop.pending} />
                <span className="poap-pill">
                  {drop.mode === "checkin" ? t("Claim at check-in") : drop.mode === "secret" ? t("Secret / QR") : t("Manual airdrop")}
                </span>
              </div>
            </div>
          </div>
          {!drop.owned && drop.active ? (
            drop.mode === "checkin" ? (
              drop.eligible ? (
                <Button variant="primary" disabled={busyId === drop.id} onClick={() => void doClaim(drop)}>
                  {t("POAP Claim")}
                </Button>
              ) : (
                <p className="poap-meta">{t("Check in to the event to claim")}</p>
              )
            ) : drop.mode === "secret" ? (
              <div className="poap-claim-row">
                <input
                  className="poap-input"
                  value={codes[drop.id] ?? ""}
                  placeholder={t("Enter secret to claim")}
                  aria-label={t("Enter secret to claim")}
                  onChange={(e) => setCodes((prev) => ({ ...prev, [drop.id]: e.target.value }))}
                />
                <Button variant="primary" disabled={busyId === drop.id} onClick={() => void doClaim(drop)}>
                  {t("Claim")}
                </Button>
              </div>
            ) : null
          ) : null}
          <div className="poap-actions">
            {drop.event ? (
              <Button variant="ghost" onClick={() => go(`/events/${recordSlug(drop.event, drop.eventTitle || "", evCodes)}`)}>
                {t("View event")}
              </Button>
            ) : null}
            {drop.canManage ? (
              <Button
                variant="ghost"
                onClick={() => {
                  actions.setEditing(drop.id);
                  actions.setTab("studio");
                }}
              >
                {t("Edit / Airdrop")}
              </Button>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  );
}

function StudioView({
  props,
  snap,
  initialEvent,
  dropCodes,
}: {
  readonly props: PoapProps;
  readonly snap: PoapSnap;
  readonly initialEvent: string;
  readonly dropCodes: ReadonlyMap<string, string>;
}): ReactNode {
  const {
    useStore,
    actions,
    useFile,
    useName,
    issue,
    update,
    remove,
    grant,
    revoke,
    uploadImage,
    drawArt,
    readImage,
    publicUrl,
    copyText,
    toast,
    t,
  } = props;
  const editingId = useStore((s) => s.editingId);
  const previewOff = useStore((s) => s.previewOff);
  const current = useMemo(() => snap.drops.find((d) => d.id === editingId) ?? null, [snap.drops, editingId]);
  const manageableEvents = useMemo(() => snap.events.filter((e) => e.canManage), [snap.events]);
  const manageableDrops = useMemo(() => snap.drops.filter((d) => d.canManage), [snap.drops]);

  const draftKey = current ? `${current.id}:${current.at}` : `new:${initialEvent}`;
  const baseDraft = (): PoapDropDraft =>
    current
      ? {
          title: current.title,
          about: current.about,
          event: current.event,
          frame: current.frame,
          mode: current.mode,
          secret: current.secret,
          active: current.active,
          image: current.image,
        }
      : {
          title: "",
          about: "",
          event: initialEvent,
          frame: "stamp",
          mode: initialEvent ? "checkin" : "secret",
          secret: "",
          active: true,
          image: null,
        };
  const [draftState, setDraftState] = useState<{ readonly key: string; readonly draft: PoapDropDraft }>(() => ({
    key: draftKey,
    draft: baseDraft(),
  }));
  const form = draftState.key === draftKey ? draftState.draft : baseDraft();
  const patchForm = (patch: Partial<PoapDropDraft>): void =>
    setDraftState((prev) => ({ key: draftKey, draft: { ...(prev.key === draftKey ? prev.draft : baseDraft()), ...patch } }));
  const { title, about = "", event: eventId = "", frame, mode, secret = "", active = true, image = null } = form;
  const setTitle = (v: string): void => patchForm({ title: v });
  const setAbout = (v: string): void => patchForm({ about: v });
  const setEventId = (v: string): void => patchForm({ event: v });
  const setFrame = (v: PoapFrame): void => patchForm({ frame: v });
  const setMode = (v: PoapMode): void => patchForm({ mode: v });
  const setSecret = (v: string): void => patchForm({ secret: v });
  const setActive = (v: boolean): void => patchForm({ active: v });
  const setImage = (v: PoapImage | null): void => patchForm({ image: v });
  const [artPrompt, setArtPrompt] = useState("");
  const [artList, setArtList] = useState<readonly PoapImage[]>([]);
  const [drawing, setDrawing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [airdropWho, setAirdropWho] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  const onSave = async (): Promise<void> => {
    setSaving(true);
    const draft: PoapDropDraft = { title, about, event: eventId, frame, image, mode, secret, active };
    if (current) {
      const res = await update(current.id, draft);
      if (res.ok) toast(t("POAP drop updated"));
      else toast(res.error.messageKey, true);
    } else {
      const res = await issue(draft);
      if (res.ok) {
        actions.setEditing(res.data.id);
        toast(t("POAP issued"));
      } else {
        toast(res.error.messageKey, true);
      }
    }
    setSaving(false);
  };

  const onDelete = async (): Promise<void> => {
    if (!current) return;
    const res = await remove(current.id);
    if (res.ok) {
      actions.setEditing("");
      toast(t("POAP drop deleted"));
    } else {
      toast(res.error.messageKey, true);
    }
  };

  const onPickFile = async (file: File): Promise<void> => {
    try {
      const pic = await readImage(file);
      const res = await uploadImage(pic);
      if (res.ok) {
        setImage(res.data);
        toast(t("Artwork uploaded"));
      } else {
        toast(res.error.messageKey, true);
      }
    } catch (err) {
      toast((err as Error).message, true);
    }
  };

  const onDraw = async (): Promise<void> => {
    setDrawing(true);
    const res = await drawArt(artPrompt);
    if (res.ok) {
      setArtList((prev) => [...res.data.images, ...prev]);
      if (res.data.images[0]) setImage(res.data.images[0]);
    } else {
      toast(res.error.messageKey, true);
    }
    setDrawing(false);
  };

  const onGrant = async (): Promise<void> => {
    if (!current || !airdropWho.trim()) return;
    const res = await grant(current.id, airdropWho.trim());
    if (res.ok) {
      setAirdropWho("");
      toast(t("POAP airdropped"));
    } else {
      toast(res.error.messageKey, true);
    }
  };

  const onRevoke = async (who: string): Promise<void> => {
    if (!current) return;
    const res = await revoke(current.id, who);
    if (res.ok) toast(t("POAP revoked"));
    else toast(res.error.messageKey, true);
  };

  const claimUrl = current
    ? publicUrl(
        `/poap/claim/${recordSlug(current.id, current.title, dropCodes)}${current.mode === "secret" && current.secret ? `?s=${encodeURIComponent(current.secret)}` : ""}`,
      )
    : "";

  const copyUrl = async (): Promise<void> => {
    if (!claimUrl) return;
    const ok = await copyText(claimUrl);
    toast(ok ? t("Claim link copied") : t("Copy failed"), !ok);
  };

  return (
    <div className="poap-studio">
      <section className="poap-panel">
        <div className="poap-slot-head">
          <h2>{current ? t("Edit POAP") : t("Issue New POAP")}</h2>
          {manageableDrops.length ? (
            <select
              className="poap-select"
              style={{ width: "auto" }}
              aria-label={t("Select existing POAP")}
              value={editingId}
              onChange={(e) => actions.setEditing(e.target.value)}
            >
              <option value="">{t("+ Create new")}</option>
              {manageableDrops.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        <div className="poap-field">
          <label htmlFor="poap-title">{t("POAP title")}</label>
          <input
            id="poap-title"
            className="poap-input"
            maxLength={POAP_TITLE_MAX}
            placeholder={t("e.g. Chiang Mai Night Seal")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="poap-field">
          <label htmlFor="poap-about">{t("Description (optional)")}</label>
          <textarea
            id="poap-about"
            className="poap-textarea"
            rows={2}
            maxLength={POAP_ABOUT_MAX}
            placeholder={t("What this POAP commemorates or how to claim it")}
            value={about}
            onChange={(e) => setAbout(e.target.value)}
          />
        </div>

        <div className="poap-field">
          <label htmlFor="poap-event">{t("Scope")}</label>
          <select
            id="poap-event"
            className="poap-select"
            value={eventId}
            onChange={(e) => {
              const next = e.target.value;
              setEventId(next);
              if (next === "" && mode === "checkin") setMode("secret");
            }}
          >
            <option value="">{t("Standalone city POAP (no event)")}</option>
            {manageableEvents.map((ev) => (
              <option key={ev.id} value={ev.id}>
                {ev.title}
              </option>
            ))}
          </select>
        </div>

        <div className="poap-field">
          <span className="poap-label">{t("Distribution mode")}</span>
          <div className="poap-seg">
            {(
              [
                ["checkin", t("Linked event check-in"), eventId === ""],
                ["secret", t("Secret / Venue QR"), false],
                ["manual", t("Manual airdrop by host"), false],
              ] as const
            ).map(([k, label, disabled]) => (
              <button key={k} type="button" aria-pressed={mode === k} disabled={disabled} onClick={() => setMode(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {mode === "secret" ? (
          <div className="poap-field">
            <label htmlFor="poap-secret">{t("Claim secret (embedded in QR link)")}</label>
            <input
              id="poap-secret"
              className="poap-input"
              maxLength={POAP_SECRET_MAX}
              placeholder={t("e.g. CNX2026")}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </div>
        ) : null}

        <div className="poap-field">
          <span className="poap-label">{t("Frame style")}</span>
          <div className="poap-seg">
            {(
              [
                ["stamp", t("Stamp")],
                ["badge", t("Badge")],
                ["date", t("Date stamp")],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" aria-pressed={frame === k} onClick={() => setFrame(k)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="poap-field">
          <span className="poap-label">{t("Artwork")}</span>
          <div className="poap-actions">
            <Button onClick={() => fileInput.current?.click()}>
              <Upload aria-hidden />
              {t("Upload image")}
            </Button>
            {image ? (
              <Button variant="ghost" onClick={() => setImage(null)}>
                {t("Clear image (use date stamp)")}
              </Button>
            ) : null}
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onPickFile(file);
                e.target.value = "";
              }}
            />
          </div>
        </div>

        <div className="poap-field">
          <label htmlFor="poap-prompt">{t("AI artwork candidates (optional)")}</label>
          <div className="poap-claim-row">
            <input
              id="poap-prompt"
              className="poap-input"
              maxLength={POAP_PROMPT_MAX}
              placeholder={t("Prompt, e.g. seaside lighthouse, blue and orange stamp")}
              value={artPrompt}
              onChange={(e) => setArtPrompt(e.target.value)}
            />
            <Button disabled={drawing} onClick={() => void onDraw()}>
              <Sparkles aria-hidden />
              {drawing ? t("Drawing…") : t("Draw 4 options")}
            </Button>
          </div>
          {!snap.artAvailable ? (
            <p className="poap-meta">{t("AI art service is not enabled in this city. Upload an image or use the date stamp.")}</p>
          ) : null}
          {artList.length ? (
            <div className="poap-art-grid">
              {artList.map((pic) => (
                <button
                  key={pic.cid}
                  type="button"
                  className={`poap-art-pick${image?.cid === pic.cid ? " on" : ""}`}
                  onClick={() => setImage(pic)}
                >
                  <DropVisual
                    frame={frame === "date" ? "stamp" : frame}
                    image={pic}
                    title={title}
                    cityName={snap.city?.name ?? ""}
                    id={pic.cid}
                    at={Date.now()}
                    off={false}
                    size="sm"
                    useFile={useFile}
                  />
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="poap-actions">
          <label className="poap-meta" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />
            {t("Open for claiming")}
          </label>
        </div>

        <div className="poap-actions">
          <Button variant="primary" disabled={saving} onClick={() => void onSave()}>
            {current ? t("Save changes") : t("Issue POAP")}
          </Button>
          {current && current.by === snap.me ? (
            <Button variant="danger" onClick={() => void onDelete()}>
              {t("Delete drop")}
            </Button>
          ) : null}
        </div>
      </section>

      <aside className="poap-panel">
        <h3>{t("Live Preview")}</h3>
        <div className="poap-preview-stage">
          <DropVisual
            frame={frame}
            image={image}
            title={title || t("Untitled POAP")}
            cityName={snap.city?.name ?? ""}
            id={current?.id ?? title}
            at={current?.eventStart || current?.at || Date.now()}
            off={previewOff}
            useFile={useFile}
          />
          <div className="poap-seg">
            <button type="button" aria-pressed={!previewOff} onClick={() => actions.setPreviewOff(false)}>
              {t("Owned state")}
            </button>
            <button type="button" aria-pressed={previewOff} onClick={() => actions.setPreviewOff(true)}>
              {t("Unclaimed state")}
            </button>
          </div>
        </div>

        {current ? (
          <>
            <div className="poap-qr-wrap">
              <Qr value={claimUrl} className="poap-qr" />
              <p className="poap-mono">{claimUrl}</p>
              <Button onClick={() => void copyUrl()}>
                <Copy aria-hidden />
                {t("Copy claim link")}
              </Button>
            </div>

            <div className="poap-field">
              <label htmlFor="poap-airdrop">{t("Manual airdrop (enter DID or pick resident)")}</label>
              <div className="poap-claim-row">
                <input
                  id="poap-airdrop"
                  className="poap-input"
                  list="poap-residents"
                  placeholder="did:zu:..."
                  value={airdropWho}
                  onChange={(e) => setAirdropWho(e.target.value)}
                />
                <datalist id="poap-residents">
                  {(snap.city?.residents ?? []).map((did) => (
                    <ResidentOption key={did} did={did} useName={useName} />
                  ))}
                </datalist>
                <Button variant="primary" onClick={() => void onGrant()}>
                  {t("Airdrop")}
                </Button>
              </div>
            </div>

            <div className="poap-field">
              <span className="poap-label">{t("Holders ({n})", { n: current.holders.length })}</span>
              {current.holders.length ? (
                <ul className="poap-holders">
                  {current.holders.map((h) => (
                    <HolderRow
                      key={h.who}
                      who={h.who}
                      via={h.via}
                      pending={h.pending}
                      useName={useName}
                      onRevoke={() => void onRevoke(h.who)}
                      t={t}
                    />
                  ))}
                </ul>
              ) : (
                <p className="poap-meta">{t("No holders yet")}</p>
              )}
            </div>
          </>
        ) : (
          <p className="poap-meta">{t("Claim QR code and manual airdrop controls appear after issuing.")}</p>
        )}
      </aside>
    </div>
  );
}

function ResidentOption({ did, useName }: { readonly did: string; readonly useName: PoapProps["useName"] }): ReactNode {
  const name = useName(did);
  return <option value={did}>{name}</option>;
}

function HolderRow({
  who,
  via,
  pending,
  useName,
  onRevoke,
  t,
}: {
  readonly who: string;
  readonly via: "checkin" | "secret" | "grant";
  readonly pending: boolean;
  readonly useName: PoapProps["useName"];
  readonly onRevoke: () => void;
  readonly t: PoapProps["t"];
}): ReactNode {
  const name = useName(who);
  return (
    <li>
      <span>
        <strong>{name}</strong>
        {" · "}
        <span className="poap-meta">{via === "checkin" ? t("Check-in") : via === "secret" ? t("Secret") : t("Airdrop")}</span>
        <Unsent pending={pending} />
      </span>
      <Button variant="ghost" onClick={onRevoke}>
        {t("Revoke")}
      </Button>
    </li>
  );
}
