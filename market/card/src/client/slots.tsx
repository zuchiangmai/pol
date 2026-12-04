import type { ReactNode } from "react";
import type { ResolvedContact } from "../model.ts";
import { type CardOverlayProps, channelShortLabel, type EventPersonProps, type GardenCardProps, type HallCardProps } from "./face.ts";
import { CardAvatarView, PersonCardEditSheet, PersonCardSheet } from "./sheets.tsx";
import "./card.css";

function contactKey(c: ResolvedContact): string {
  return `${c.kind}:${c.mode === "open" ? c.href : c.mode === "email" ? c.email : c.value}`;
}

/** Single overlay host (`"shell.overlay"`) owning `"card.sections"` and rendering Namecard view & edit sheets. */
export function CardOverlay({
  useCards,
  useNames,
  useOverlay,
  useFile,
  openEditor,
  closeOverlay,
  saveCard,
  copyText,
  readAvatar,
  toast,
  go,
  renderSlot,
  t,
}: CardOverlayProps): ReactNode {
  const snap = useCards((s) => s);
  const names = useNames((n) => n);
  const overlay = useOverlay((o) => o);
  const viewingDid = overlay.viewingDid;

  return (
    <>
      {viewingDid !== null ? (
        <PersonCardSheet
          open
          onOpenChange={(next) => {
            if (!next) closeOverlay();
          }}
          did={viewingDid}
          snap={snap}
          names={names}
          useFile={useFile}
          copyText={copyText}
          toast={toast}
          go={go}
          renderSlot={renderSlot}
          onEdit={snap.me !== "" && snap.me === viewingDid && !snap.closed ? openEditor : undefined}
          t={t}
        />
      ) : null}
      <PersonCardEditSheet
        open={overlay.editing}
        onOpenChange={(next) => {
          if (!next) closeOverlay();
        }}
        snap={snap}
        names={names}
        useFile={useFile}
        saveCard={saveCard}
        readAvatar={readAvatar}
        toast={toast}
        t={t}
      />
    </>
  );
}

/** Identity settings Namecard panel (`"app-hall.card"`), showing bio and contact channels below `ProfileCard`. */
export function HallCardPanel({ did, useCards, openCard, openEditor, t }: HallCardProps): ReactNode {
  const snap = useCards((s) => s);
  const profile = snap.people[did];
  const bio = profile?.bio ?? "";
  const contacts = profile?.contacts ?? [];

  return (
    <div className="cd-hall-card">
      <div className="cd-hall-who">
        <strong className="cd-hall-name">{t("Profile Card")}</strong>
        <p className={bio !== "" ? "cd-hall-bio" : "cd-hall-bio muted"} dir="auto">
          {bio !== "" ? bio : t("Add a one-line bio and contact channels so people can reach you from events.")}
        </p>
        {contacts.length > 0 ? (
          <div className="cd-chip-row">
            {contacts.slice(0, 6).map((c) => (
              <span key={contactKey(c)} className="cd-mini-chip">
                {channelShortLabel(c.kind, t)}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      <div className="cd-hall-acts">
        <button type="button" className="btn" onClick={() => openCard(did)}>
          {t("Preview Card")}
        </button>
        {!snap.closed ? (
          <button type="button" className="btn primary" onClick={openEditor}>
            {t("Edit Card")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Interactive organizer/speaker/guest trigger (`"events.person"`) opening a Namecard Sheet in place. */
export function EventPersonItem({ did, variant, subtitle, useCards, useNames, useFile, openCard, t }: EventPersonProps): ReactNode {
  const snap = useCards((s) => s);
  const names = useNames((n) => n);

  const profile = snap.people[did];
  const displayName = (profile?.name && profile.name !== "" ? profile.name : names.of(did)) || did.slice(-6);
  const handle = profile?.handle || names.handle(did) || "";
  const contacts = profile?.contacts ?? [];
  const subline = subtitle?.trim() || profile?.bio || (handle !== "" ? `@${handle}` : "");

  if (variant === "guest") {
    return (
      <button type="button" className="cd-ev-guest" onClick={() => openCard(did)}>
        <span className="cd-ev-guest-name" dir="auto">
          {displayName}
        </span>
        {contacts.length > 0 ? <span className="cd-ev-dot">{t("Card")}</span> : null}
      </button>
    );
  }

  return (
    <button type="button" className={variant === "speaker" ? "cd-ev-person speaker" : "cd-ev-person host"} onClick={() => openCard(did)}>
      <CardAvatarView did={did} avatar={profile?.avatar} size={variant === "speaker" ? 34 : 38} useFile={useFile} />
      <span className="cd-ev-text">
        <span className="cd-ev-title-line">
          <strong className="cd-ev-name" dir="auto">
            {displayName}
          </strong>
          {contacts.slice(0, 3).map((c) => (
            <span key={contactKey(c)} className="cd-mini-chip">
              {channelShortLabel(c.kind, t)}
            </span>
          ))}
        </span>
        {subline !== "" ? (
          <span className="cd-ev-sub" dir="auto">
            {subline}
          </span>
        ) : null}
      </span>
      <span className="cd-ev-open" aria-hidden="true">
        {t("Card")} ›
      </span>
    </button>
  );
}

/** Optional Namecard contact bar (`"garden.card"`) rendered on `/@handle` pages when contacts exist. */
export function GardenCardBar({ did, useCards, openCard, t }: GardenCardProps): ReactNode {
  const snap = useCards((s) => s);
  const profile = snap.people[did];
  const isMe = snap.me !== "" && snap.me === did;
  if (!profile || (profile.contacts.length === 0 && !isMe)) return null;

  return (
    <div className="cd-garden-bar">
      <button type="button" className="cd-garden-btn" onClick={() => openCard(did)}>
        <span>{t("Card & Contacts")}</span>
        {profile.contacts.slice(0, 3).map((c) => (
          <span key={contactKey(c)} className="cd-mini-chip">
            {channelShortLabel(c.kind, t)}
          </span>
        ))}
      </button>
    </div>
  );
}
