import type { ActionOutcome } from "@pol/app-kit";
import type { EntryProps, MainProps, RenderSlotOf, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type {} from "@pol/ui-identity/client";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useState } from "react";
import type { SetCardOutput } from "../commands.ts";
import type {
  CardAvatar,
  CardLink,
  CardSnap,
  ContactKind,
  PersonCardProfile,
  ResolvedContact,
  SaveCardAvatarInput,
  SaveCardInput,
} from "../model.ts";
import type { CardStoreProps } from "./store.ts";

export interface CardOverlayState {
  readonly viewingDid: string | null;
  readonly editing: boolean;
}

export interface CardFace {
  readonly hooks: {
    readonly cards: Source<CardSnap>;
    readonly overlay: Source<CardOverlayState>;
  };
  readonly openCard: (did: string) => void;
  readonly openEditor: () => void;
  readonly closeOverlay: () => void;
  readonly saveCard: (input: SaveCardInput) => Promise<ActionOutcome<SetCardOutput>>;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly readAvatar: (file: File) => Promise<{ readonly bytes: Uint8Array; readonly mime: string }>;
}

export type CardPageProps = MainProps<CardFace, "card"> & CardStoreProps;
export type CardOverlayProps = EntryProps<"shell.overlay", CardFace, "card.sections", "card">;
export type HallCardProps = EntryProps<"app-hall.card", CardFace, never, "card">;
export type EventPersonProps = EntryProps<"events.person", CardFace, never, "card">;
export type GardenCardProps = EntryProps<"garden.card", CardFace, never, "card">;
type T = CardPageProps["t"];

const CONTACT_ORDER: readonly ContactKind[] = [
  "telegram",
  "wechat",
  "x",
  "email",
  "whatsapp",
  "discord",
  "signal",
  "github",
  "website",
  "other",
];

function channelLabel(kind: ContactKind, t: T): string {
  switch (kind) {
    case "telegram":
      return "Telegram";
    case "wechat":
      return t("WeChat");
    case "x":
      return "X";
    case "email":
      return t("Email");
    case "whatsapp":
      return "WhatsApp";
    case "discord":
      return "Discord";
    case "signal":
      return "Signal";
    case "github":
      return "GitHub";
    case "website":
      return t("Website");
    case "other":
      return t("Other");
  }
}

export function channelShortLabel(kind: ContactKind, t: T): string {
  switch (kind) {
    case "telegram":
      return "TG";
    case "wechat":
      return t("WeChat");
    case "x":
      return "X";
    case "email":
      return t("Email");
    case "whatsapp":
      return "WA";
    case "discord":
      return "Discord";
    case "signal":
      return "Signal";
    case "github":
      return "GitHub";
    case "website":
      return t("Web");
    case "other":
      return t("Link");
  }
}

function channelPlaceholder(kind: ContactKind, t: T): string {
  switch (kind) {
    case "telegram":
      return t("@username or t.me/…");
    case "wechat":
      return t("WeChat ID (tap to copy)");
    case "x":
      return t("@handle or x.com/…");
    case "email":
      return "name@example.com";
    case "whatsapp":
      return t("+66… or wa.me/…");
    case "discord":
      return t("Username or invite link");
    case "signal":
      return t("Username or signal.me/…");
    case "github":
      return t("Username or github.com/…");
    case "website":
      return "https://example.com";
    case "other":
      return t("Link or handle");
  }
}

function isCopyFirstChannel(kind: ContactKind): boolean {
  return kind === "wechat" || kind === "email" || kind === "discord" || kind === "signal";
}

function roleBadgeText(role: PersonCardProfile["role"], t: T): string {
  switch (role) {
    case "coordinator":
      return t("Coordinator");
    case "curator":
      return t("Curator");
    case "resident":
      return t("Resident");
    case "visitor":
      return "";
  }
}

export function CardAvatarView({
  did,
  avatar,
  size,
  useFile,
}: {
  readonly did: string;
  readonly avatar: CardAvatar | undefined;
  readonly size: number;
  readonly useFile: (cid: string, type: string) => string | undefined;
}): ReactNode {
  const file = avatar && "file" in avatar ? avatar.file : undefined;
  const url = useFile(file?.hash ?? "", file?.mime ?? "");
  if (file && url) {
    return (
      <span className="cd-avatar" style={{ width: `${size}px`, height: `${size}px` }}>
        <img className="cd-avatar-img" src={url} alt="" width={size} height={size} />
      </span>
    );
  }
  return (
    <span className="cd-avatar" style={{ width: `${size}px`, height: `${size}px` }}>
      <Sigil value={did} size={size} />
    </span>
  );
}

function ChannelMark({ kind, t }: { readonly kind: ContactKind; readonly t: T }): ReactNode {
  return (
    <span className="cd-chan-mark" data-kind={kind} aria-hidden="true">
      {channelShortLabel(kind, t)}
    </span>
  );
}

export function PersonCardBody({
  did,
  snap,
  useName,
  useFile,
  copyText,
  toast,
  go,
  renderSlot,
  onClose,
  onEdit,
  t,
}: {
  readonly did: string;
  readonly snap: CardSnap;
  readonly useName: CardPageProps["useName"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly go: (address: string) => void;
  readonly renderSlot?: RenderSlotOf<"card.sections"> | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onEdit?: (() => void) | undefined;
  readonly t: T;
}): ReactNode {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  useEffect(() => {
    if (copiedKey === null) return;
    const timer = setTimeout(() => setCopiedKey(null), 2000);
    return () => clearTimeout(timer);
  }, [copiedKey]);

  const profile = snap.people[did];
  const isMe = snap.me !== "" && snap.me === did;
  const fallbackName = useName(did);
  const fallbackTail = `…${did.slice(-6)}`;
  const displayName = (profile?.name && profile.name !== "" ? profile.name : fallbackName) || fallbackTail;
  const handle = profile?.handle || "";
  const subHandle = handle !== "" ? `@${handle}` : displayName !== fallbackTail ? fallbackTail : "";
  const badge = profile ? roleBadgeText(profile.role, t) : "";
  const bio = profile?.bio ?? "";
  const contacts = profile?.contacts ?? [];

  const copyContact = async (key: string, label: string, value: string): Promise<void> => {
    const ok = await copyText(value);
    if (ok) {
      setCopiedKey(key);
      toast(t("Copied {label}: {value}", { label, value }));
    } else {
      toast(t("Couldn’t copy automatically. Please copy manually."), true);
    }
  };

  const renderContactRow = (contact: ResolvedContact, index: number): ReactNode => {
    const key = `${contact.kind}-${index}`;
    const label = contact.kind === "other" && contact.label !== "" ? contact.label : channelLabel(contact.kind, t);
    const copied = copiedKey === key;

    if (contact.mode === "open") {
      return (
        <li key={key} className="cd-contact-item">
          <a className="cd-contact" href={contact.href} target="_blank" rel="noopener noreferrer">
            <ChannelMark kind={contact.kind} t={t} />
            <span className="cd-contact-body">
              <span className="cd-contact-label">{label}</span>
              <span className="cd-contact-val">{contact.display}</span>
            </span>
            <span className="cd-afford open">
              {t("Open")} <span aria-hidden="true">↗</span>
            </span>
          </a>
        </li>
      );
    }

    if (contact.mode === "email") {
      return (
        <li key={key} className={copied ? "cd-contact-item cd-email-group copied" : "cd-contact-item cd-email-group"}>
          <button type="button" className="cd-contact cd-contact-main" onClick={() => void copyContact(key, label, contact.email)}>
            <ChannelMark kind="email" t={t} />
            <span className="cd-contact-body">
              <span className="cd-contact-label">{label}</span>
              <span className="cd-contact-val">{contact.email}</span>
            </span>
            <span className={copied ? "cd-afford ok" : "cd-afford"}>{copied ? t("✓ Copied") : t("Copy")}</span>
          </button>
          <a className="cd-mail-open" href={contact.href} aria-label={t("Send email")} title={t("Send email")}>
            ↗
          </a>
        </li>
      );
    }

    return (
      <li key={key} className="cd-contact-item">
        <button
          type="button"
          className={copied ? "cd-contact copied" : "cd-contact"}
          onClick={() => void copyContact(key, label, contact.value)}
        >
          <ChannelMark kind={contact.kind} t={t} />
          <span className="cd-contact-body">
            <span className="cd-contact-label">{label}</span>
            <span className="cd-contact-val">{contact.value}</span>
          </span>
          <span className={copied ? "cd-afford ok" : "cd-afford"}>{copied ? t("✓ Copied") : t("Copy")}</span>
        </button>
      </li>
    );
  };

  const footprint = renderSlot?.("card.sections", { did });
  const hasGardenLink = Boolean(profile?.hasGarden && handle !== "");

  return (
    <div className="cd-card">
      <div className="cd-head">
        <CardAvatarView did={did} avatar={profile?.avatar} size={60} useFile={useFile} />
        <div className="cd-who">
          <div className="cd-name-row">
            <strong className="cd-name" dir="auto">
              {displayName}
            </strong>
            {badge !== "" ? <span className="cd-role">{badge}</span> : null}
          </div>
          {subHandle !== "" ? (
            <div className="cd-sub">
              <span className="cd-handle">{subHandle}</span>
            </div>
          ) : null}
        </div>
        {isMe && !snap.closed && onEdit ? (
          <button type="button" className="btn cd-edit-trigger" onClick={onEdit}>
            {t("Edit")}
          </button>
        ) : null}
      </div>

      {bio !== "" ? (
        <p className="cd-bio" dir="auto">
          {bio}
        </p>
      ) : null}

      {contacts.length > 0 ? (
        <div className="cd-contacts-wrap">
          <div className="cd-sec-label">{t("Contact Channels")}</div>
          <ul className="cd-contacts">{contacts.map((c, idx) => renderContactRow(c, idx))}</ul>
        </div>
      ) : bio === "" ? (
        <div className="cd-empty-box">
          <p className="cd-empty">{isMe ? t("No bio or contact channels added yet.") : t("No bio or contact channels shared yet.")}</p>
          {isMe && !snap.closed && onEdit ? (
            <button type="button" className="btn primary cd-empty-btn" onClick={onEdit}>
              {t("Complete my card")}
            </button>
          ) : null}
        </div>
      ) : null}

      {footprint || hasGardenLink ? (
        <div className="cd-foot">
          {footprint}
          {hasGardenLink ? (
            <a
              className="cd-garden-link"
              href={`/@${handle}`}
              onClick={(e) => {
                e.preventDefault();
                onClose?.();
                go(`/@${handle}`);
              }}
            >
              <span>{t("Personal Garden")}</span>
              <span className="cd-garden-path">{`/@${handle} ↗`}</span>
            </a>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function PersonCardSheet({
  open,
  onOpenChange,
  did,
  snap,
  useName,
  useFile,
  copyText,
  toast,
  go,
  renderSlot,
  onEdit,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly did: string;
  readonly snap: CardSnap;
  readonly useName: CardPageProps["useName"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly go: (address: string) => void;
  readonly renderSlot?: RenderSlotOf<"card.sections"> | undefined;
  readonly onEdit?: (() => void) | undefined;
  readonly t: T;
}): ReactNode {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t("Profile Card")} closeLabel={t("Close")} className="cd-sheet">
      {open ? (
        <PersonCardBody
          did={did}
          snap={snap}
          useName={useName}
          useFile={useFile}
          copyText={copyText}
          toast={toast}
          go={go}
          renderSlot={renderSlot}
          onClose={() => onOpenChange(false)}
          onEdit={onEdit}
          t={t}
        />
      ) : null}
    </Sheet>
  );
}

interface DraftRow {
  readonly id: number;
  readonly kind: ContactKind;
  readonly value: string;
}

function initialDraftRows(links: readonly CardLink[] | undefined): DraftRow[] {
  if (!links || links.length === 0) return [{ id: 1, kind: "telegram", value: "" }];
  return links.slice(0, 6).map((link, idx) => ({
    id: idx + 1,
    kind: link.kind ?? "other",
    value: link.value && link.value.trim() !== "" ? link.value : link.url,
  }));
}

export function PersonCardEditSheet({
  open,
  onOpenChange,
  snap,
  useName,
  useFile,
  saveCard,
  readAvatar,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly snap: CardSnap;
  readonly useName: CardPageProps["useName"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly saveCard: CardFace["saveCard"];
  readonly readAvatar: (file: File) => Promise<{ readonly bytes: Uint8Array; readonly mime: string }>;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly t: T;
}): ReactNode {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t("Edit Card")} closeLabel={t("Close")} className="cd-edit-sheet">
      {open ? (
        <PersonCardEditForm
          key={snap.me}
          onOpenChange={onOpenChange}
          snap={snap}
          useName={useName}
          useFile={useFile}
          saveCard={saveCard}
          readAvatar={readAvatar}
          toast={toast}
          t={t}
        />
      ) : null}
    </Sheet>
  );
}

function PersonCardEditForm({
  onOpenChange,
  snap,
  useName,
  useFile,
  saveCard,
  readAvatar,
  toast,
  t,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly snap: CardSnap;
  readonly useName: CardPageProps["useName"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly saveCard: CardFace["saveCard"];
  readonly readAvatar: (file: File) => Promise<{ readonly bytes: Uint8Array; readonly mime: string }>;
  readonly toast: (text: string, bad?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const me = snap.me;
  const profile = me !== "" ? snap.people[me] : undefined;
  const fallbackMeName = useName(me) ?? "";
  const defaultName = profile?.cardName || profile?.name || (me !== "" ? fallbackMeName : "");

  const [name, setName] = useState(defaultName);
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [rows, setRows] = useState<DraftRow[]>(() => initialDraftRows(profile?.links));
  const [nextId, setNextId] = useState(10);
  const [avatarChoice, setAvatarChoice] = useState<SaveCardAvatarInput | "keep" | "clear">("keep");
  const [saving, setSaving] = useState(false);

  const onPickAvatar = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const read = await readAvatar(file);
      setAvatarChoice(read);
    } catch {
      toast(t("Couldn’t read this image."), true);
    }
  };

  const updateRow = (id: number, patch: Partial<Omit<DraftRow, "id">>): void => {
    setRows((list) => list.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeRow = (id: number): void => {
    setRows((list) => (list.length <= 1 ? [{ id, kind: "telegram", value: "" }] : list.filter((row) => row.id !== id)));
  };

  const addRow = (): void => {
    if (rows.length >= 6) return;
    const used = new Set(rows.map((r) => r.kind));
    const pick = CONTACT_ORDER.find((k) => !used.has(k)) ?? "other";
    setRows((list) => [...list, { id: nextId, kind: pick, value: "" }]);
    setNextId((n) => n + 1);
  };

  const onSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (saving || me === "") return;
    setSaving(true);
    try {
      const res = await saveCard({
        name,
        bio,
        contacts: rows
          .filter((r) => r.value.trim() !== "")
          .map((r) => ({ kind: r.kind, value: r.value.trim(), label: channelLabel(r.kind, t) })),
        avatar: avatarChoice,
      });
      if (res.ok) {
        toast(t("Profile card saved."));
        onOpenChange(false);
      } else {
        toast(res.error.messageKey, true);
      }
    } finally {
      setSaving(false);
    }
  };

  const hasExistingAvatar = Boolean(profile?.avatar && avatarChoice !== "clear") || typeof avatarChoice === "object";

  return (
    <form className="cd-form" onSubmit={(e) => void onSubmit(e)}>
      <div className="cd-avatar-edit">
        <CardAvatarView
          did={me || "did:zu:me"}
          avatar={avatarChoice === "clear" ? undefined : profile?.avatar}
          size={56}
          useFile={useFile}
        />
        <div className="cd-avatar-acts">
          <label className="btn cd-file-label">
            {typeof avatarChoice === "object" ? t("New avatar selected") : t("Change Avatar")}
            <input type="file" accept="image/*" hidden onChange={(e) => void onPickAvatar(e)} />
          </label>
          {hasExistingAvatar ? (
            <button type="button" className="link" onClick={() => setAvatarChoice("clear")}>
              {t("Remove avatar")}
            </button>
          ) : null}
        </div>
      </div>

      <label className="cd-field">
        <span className="cd-label">{t("Display Name")}</span>
        <input
          type="text"
          className="cd-input"
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={profile?.handle ? `@${profile.handle}` : t("How people see you")}
        />
      </label>

      <label className="cd-field">
        <span className="cd-label-row">
          <span className="cd-label">{t("One-line Bio")}</span>
          <span className="cd-count">{`${bio.length}/160`}</span>
        </span>
        <textarea
          className="cd-textarea"
          rows={2}
          maxLength={160}
          value={bio}
          onChange={(e) => setBio(e.target.value)}
          placeholder={t("What you’re working on or interested in, so event attendees can get to know you")}
        />
      </label>

      <div className="cd-field">
        <span className="cd-label-row">
          <span className="cd-label">{t("Contact Channels")}</span>
          <span className="cd-hint">{t("Links open directly; IDs like WeChat copy in one tap")}</span>
        </span>
        <div className="cd-edit-rows">
          {rows.map((row) => (
            <div key={row.id} className="cd-edit-row">
              <select
                className="cd-select"
                aria-label={t("Channel")}
                value={row.kind}
                onChange={(e) => updateRow(row.id, { kind: e.target.value as ContactKind })}
              >
                {CONTACT_ORDER.map((k) => (
                  <option key={k} value={k}>
                    {channelLabel(k, t)}
                  </option>
                ))}
              </select>
              <div className="cd-edit-input-wrap">
                <input
                  type="text"
                  className="cd-input"
                  maxLength={160}
                  value={row.value}
                  onChange={(e) => updateRow(row.id, { value: e.target.value })}
                  placeholder={channelPlaceholder(row.kind, t)}
                  aria-label={channelLabel(row.kind, t)}
                />
                <span className="cd-mode-tag">{isCopyFirstChannel(row.kind) ? t("Copy") : t("Open")}</span>
              </div>
              <button type="button" className="cd-row-del" aria-label={t("Remove")} onClick={() => removeRow(row.id)}>
                ×
              </button>
            </div>
          ))}
        </div>
        {rows.length < 6 ? (
          <button type="button" className="link cd-add-row" onClick={addRow}>
            {t("+ Add contact channel")}
          </button>
        ) : null}
      </div>

      <div className="cd-form-acts">
        <button type="button" className="btn" onClick={() => onOpenChange(false)}>
          {t("Cancel")}
        </button>
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? t("Saving…") : t("Save Card")}
        </button>
      </div>
    </form>
  );
}
