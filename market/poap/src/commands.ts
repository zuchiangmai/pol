import {
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  recordCodeMap,
  resolvePersonSlug,
  resolveRecordSlug,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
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
  type PoapOrigin,
  type PoapSnap,
} from "./model.ts";

interface PoapDropSummary {
  readonly id: string;
  readonly code: string;
  readonly key: string;
  readonly by: string;
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly event: string;
  readonly eventCode?: string;
  readonly eventTitle: string;
  readonly frame: PoapFrame;
  readonly image?: PoapImage;
  readonly mode: PoapMode;
  readonly secret?: string;
  readonly active: boolean;
  readonly pending: boolean;
  readonly canManage: boolean;
  readonly owned: boolean;
  readonly ownedAt?: number;
  readonly ownedVia?: PoapOrigin;
  readonly eligible: boolean;
  readonly revoked: boolean;
  readonly count: number;
  readonly holders: readonly {
    readonly who: string;
    readonly at: number;
    readonly via: PoapOrigin;
    readonly by: string;
    readonly pending: boolean;
  }[];
}

interface PoapEventDropCode {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly mode: PoapMode;
  readonly active: boolean;
  readonly count: number;
  readonly owned: boolean;
  readonly secret?: string;
}

interface PoapEventItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly start: number;
  readonly tz: string;
  readonly canManage: boolean;
  readonly checkedIn: boolean;
  readonly drops: readonly PoapEventDropCode[];
}

interface PoapListOutput {
  readonly city?: { readonly id: string; readonly name: string; readonly canIssueCity: boolean };
  readonly me: string;
  readonly artAvailable: boolean;
  readonly total: number;
  readonly drops: readonly PoapDropSummary[];
}

interface PoapShowOutput {
  readonly drop: PoapDropSummary;
}

interface PoapEventsOutput {
  readonly total: number;
  readonly events: readonly PoapEventItem[];
}

export interface PoapDropMutationOutput {
  readonly id: string;
  readonly code: string;
  readonly key: string;
  readonly title: string;
  readonly event: string;
  readonly mode: PoapMode;
  readonly frame: PoapFrame;
  readonly active: boolean;
}

export interface PoapRemoveOutput {
  readonly removed: boolean;
  readonly id: string;
  readonly code: string;
}

export interface PoapClaimOutput {
  readonly claimed: boolean;
  readonly alreadyOwned: boolean;
  readonly id: string;
  readonly code: string;
  readonly mode: PoapMode;
}

export interface PoapGrantOutput {
  readonly granted: boolean;
  readonly id: string;
  readonly code: string;
  readonly who: string;
}

export interface PoapRevokeOutput {
  readonly revoked: boolean;
  readonly id: string;
  readonly code: string;
  readonly who: string;
}

export interface PoapUploadImageOutput {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
}

export interface PoapDrawArtOutput {
  readonly images: readonly PoapImage[];
}

interface PoapCommandOps {
  readSnap(): Promise<PoapSnap>;
  resolveHandle?: ((handle: string) => Promise<string | undefined>) | undefined;
  createDrop(draft: PoapDropDraft): Promise<string>;
  updateDrop(dropId: string, draft: PoapDropDraft): Promise<void>;
  deleteDrop(dropId: string): Promise<{ readonly removed: boolean }>;
  claimDrop(dropId: string, secret?: string): Promise<{ readonly claimed: boolean }>;
  grantDrop(dropId: string, who: string, note?: string): Promise<void>;
  revokeDrop(dropId: string, who: string): Promise<void>;
  uploadImage(input: { readonly bytes: Uint8Array; readonly type: string }): Promise<PoapImage>;
  drawArt(prompt: string): Promise<readonly PoapImage[]>;
}

const imageSchema = s.object({
  cid: s.string(),
  type: s.string(),
  size: s.int(),
});

const holderSchema = s.object({
  who: s.string(),
  at: s.int(),
  via: s.oneOf("checkin", "secret", "grant"),
  by: s.string(),
  pending: s.boolean(),
});

const dropSchema = s.object({
  id: s.string(),
  code: s.string(),
  key: s.string(),
  by: s.string(),
  at: s.int(),
  title: s.string(),
  about: s.string(),
  event: s.string(),
  eventCode: s.optional(s.string()),
  eventTitle: s.string(),
  frame: s.oneOf("stamp", "badge", "date"),
  image: s.optional(imageSchema),
  mode: s.oneOf("checkin", "secret", "manual"),
  secret: s.optional(s.string()),
  active: s.boolean(),
  pending: s.boolean(),
  canManage: s.boolean(),
  owned: s.boolean(),
  ownedAt: s.optional(s.int()),
  ownedVia: s.optional(s.oneOf("checkin", "secret", "grant")),
  eligible: s.boolean(),
  revoked: s.boolean(),
  count: s.int(),
  holders: s.array(holderSchema),
});

const eventDropCodeSchema = s.object({
  id: s.string(),
  code: s.string(),
  title: s.string(),
  mode: s.oneOf("checkin", "secret", "manual"),
  active: s.boolean(),
  count: s.int(),
  owned: s.boolean(),
  secret: s.optional(s.string()),
});

const eventSchema = s.object({
  id: s.string(),
  code: s.string(),
  title: s.string(),
  start: s.int(),
  tz: s.string(),
  canManage: s.boolean(),
  checkedIn: s.boolean(),
  drops: s.array(eventDropCodeSchema),
});

interface PoapCommandArgs {
  readonly list: {
    readonly mine?: boolean;
    readonly event?: string;
    readonly active?: boolean;
    readonly mode?: PoapMode;
    readonly limit?: number;
  };
  readonly show: {
    readonly id: string;
  };
  readonly events: {
    readonly manageable?: boolean;
  };
  readonly issue: {
    readonly title: string;
    readonly about?: string;
    readonly event?: string;
    readonly frame?: PoapFrame;
    readonly mode?: PoapMode;
    readonly secret?: string;
    readonly active?: boolean;
    readonly imageCid?: string;
    readonly imageType?: string;
    readonly imageSize?: number;
  };
  readonly update: {
    readonly id: string;
    readonly title: string;
    readonly about?: string;
    readonly event?: string;
    readonly frame?: PoapFrame;
    readonly mode?: PoapMode;
    readonly secret?: string;
    readonly active?: boolean;
    readonly imageCid?: string;
    readonly imageType?: string;
    readonly imageSize?: number;
    readonly clearImage?: boolean;
  };
  readonly remove: {
    readonly id: string;
  };
  readonly claim: {
    readonly id: string;
    readonly secret?: string;
  };
  readonly grant: {
    readonly id: string;
    readonly who: string;
    readonly note?: string;
  };
  readonly revoke: {
    readonly id: string;
    readonly who: string;
  };
  readonly uploadImage: {
    readonly bytes: Uint8Array;
    readonly type: string;
  };
  readonly drawArt: {
    readonly prompt: string;
  };
}

interface PoapCommandRet {
  readonly list: PoapListOutput;
  readonly show: PoapShowOutput;
  readonly events: PoapEventsOutput;
  readonly issue: PoapDropMutationOutput;
  readonly update: PoapDropMutationOutput;
  readonly remove: PoapRemoveOutput;
  readonly claim: PoapClaimOutput;
  readonly grant: PoapGrantOutput;
  readonly revoke: PoapRevokeOutput;
  readonly uploadImage: PoapUploadImageOutput;
  readonly drawArt: PoapDrawArtOutput;
}

function serializeDrop(drop: PoapDrop, dropCodes: ReadonlyMap<string, string>, evCodes: ReadonlyMap<string, string>): PoapDropSummary {
  const code = dropCodes.get(drop.id) ?? shortCodeOfId(drop.id, dropCodes);
  const eventCode = drop.event ? (evCodes.get(drop.event) ?? shortCodeOfId(drop.event, evCodes)) : undefined;
  return {
    id: drop.id,
    code,
    key: drop.key,
    by: drop.by,
    at: drop.at,
    title: drop.title,
    about: drop.about,
    event: drop.event,
    ...(eventCode !== undefined ? { eventCode } : {}),
    eventTitle: drop.eventTitle,
    frame: drop.frame,
    ...(drop.image ? { image: drop.image } : {}),
    mode: drop.mode,
    ...(drop.canManage && drop.secret !== "" ? { secret: drop.secret } : {}),
    active: drop.active,
    pending: drop.pending,
    canManage: drop.canManage,
    owned: drop.owned,
    ...(drop.ownedAt !== null ? { ownedAt: drop.ownedAt } : {}),
    ...(drop.ownedVia !== null ? { ownedVia: drop.ownedVia } : {}),
    eligible: drop.eligible,
    revoked: drop.revoked,
    count: drop.count,
    holders: drop.holders,
  };
}

function resolveDropTarget(target: string, drops: readonly PoapDrop[], dropCodes: ReadonlyMap<string, string>): PoapDrop | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const direct = drops.find((d) => d.id === trimmed || d.key === trimmed);
  if (direct) return direct;
  return resolveRecordSlug(
    trimmed,
    drops,
    (d) => d.id,
    (d) => d.title,
    dropCodes,
  );
}

function resolveEventRef(raw: string | undefined, snap: PoapSnap, evCodes: ReadonlyMap<string, string>): string {
  const trimmed = (raw ?? "").trim();
  if (trimmed === "") return "";
  const direct = snap.events.find((e) => e.id === trimmed);
  if (direct) return direct.id;
  const matched = resolveRecordSlug(
    trimmed,
    snap.events,
    (e) => e.id,
    (e) => e.title,
    evCodes,
  );
  return matched ? matched.id : trimmed;
}

async function resolvePersonDid(raw: string, snap: PoapSnap, drop: PoapDrop, ops: PoapCommandOps): Promise<string | undefined> {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const candidates = new Set<string>([...(snap.city?.residents ?? []), ...drop.holders.map((h) => h.who)]);
  if (trimmed.startsWith("@") && ops.resolveHandle) {
    const handle = trimmed.replace(/^@+/, "").toLowerCase();
    const found = await ops.resolveHandle(handle);
    if (found) return found;
  }
  return resolvePersonSlug(trimmed, candidates);
}

function imageFromScalars(
  cid: string | undefined,
  type: string | undefined,
  size: number | undefined,
  fallback: PoapImage | null,
  clear: boolean,
): PoapImage | null {
  if (clear) return null;
  if (cid !== undefined && cid.trim() !== "") {
    return {
      cid: cid.trim(),
      type: type?.trim() || "image/png",
      size: size ?? 0,
    };
  }
  return fallback;
}

function fail(err: unknown, nextStep: string): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

export function poapCommands(ops: PoapCommandOps) {
  return defineCommands<PoapCommandArgs, PoapCommandRet>({
    list: {
      doc: "List POAP drops in the current city from local device state.",
      effect: "read",
      args: s.object({
        mine: s.optional(s.doc(s.boolean(), "Only include POAP drops currently owned by the signed-in person")),
        event: s.optional(s.doc(s.string(256), "Filter by linked event ID, short code, or slug")),
        active: s.optional(s.doc(s.boolean(), "Filter by active claiming status")),
        mode: s.optional(s.doc(s.oneOf("checkin", "secret", "manual"), "Filter by distribution mode")),
        limit: s.optional(s.doc(s.int(), "Maximum number of drops to return")),
      }),
      ret: s.object({
        city: s.optional(
          s.object({
            id: s.string(),
            name: s.string(),
            canIssueCity: s.boolean(),
          }),
        ),
        me: s.string(),
        artAvailable: s.boolean(),
        total: s.int(),
        drops: s.array(dropSchema),
      }),
      async run(args): Promise<ActionOutcome<PoapListOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const evCodes = recordCodeMap(snap.events.map((e) => e.id));
          let list = snap.drops;
          if (args.mine === true) list = list.filter((d) => d.owned);
          if (args.event !== undefined && args.event.trim() !== "") {
            const evId = resolveEventRef(args.event, snap, evCodes);
            list = list.filter((d) => d.event === evId);
          }
          if (args.active !== undefined) list = list.filter((d) => d.active === args.active);
          if (args.mode !== undefined) list = list.filter((d) => d.mode === args.mode);
          const total = list.length;
          if (args.limit !== undefined) list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: { id: snap.city.id, name: snap.city.name, canIssueCity: snap.city.canIssueCity } } : {}),
              me: snap.me,
              artAvailable: snap.artAvailable,
              total,
              drops: list.map((d) => serializeDrop(d, dropCodes, evCodes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device state and retry poap.list.");
        }
      },
    },
    show: {
      doc: "Inspect one POAP drop by short code, slug, key, or full did~key ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "POAP drop short code, slug, key, or full did~key ID"),
      }),
      ret: s.object({
        drop: dropSchema,
      }),
      errs: {
        not_found: "POAP not found",
      },
      async run({ id }): Promise<ActionOutcome<PoapShowOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const evCodes = recordCodeMap(snap.events.map((e) => e.id));
          const found = resolveDropTarget(id, snap.drops, dropCodes);
          if (!found) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "POAP not found",
                nextStep: "Run poap.list to inspect available POAP drop codes and IDs.",
              },
            };
          }
          return { ok: true, data: { drop: serializeDrop(found, dropCodes, evCodes) } };
        } catch (err) {
          return fail(err, "Run poap.list and retry poap.show.");
        }
      },
    },
    events: {
      doc: "List city events with their short codes and linked POAP drops from local state.",
      effect: "read",
      args: s.object({
        manageable: s.optional(s.doc(s.boolean(), "Only include events the signed-in person can manage")),
      }),
      ret: s.object({
        total: s.int(),
        events: s.array(eventSchema),
      }),
      async run(args): Promise<ActionOutcome<PoapEventsOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const evCodes = recordCodeMap(snap.events.map((e) => e.id));
          const filtered = args.manageable === true ? snap.events.filter((e) => e.canManage) : snap.events;
          const items: PoapEventItem[] = filtered.map((ev) => {
            const evCode = evCodes.get(ev.id) ?? shortCodeOfId(ev.id, evCodes);
            const linked = snap.drops
              .filter((d) => d.event === ev.id)
              .map(
                (d): PoapEventDropCode => ({
                  id: d.id,
                  code: dropCodes.get(d.id) ?? shortCodeOfId(d.id, dropCodes),
                  title: d.title,
                  mode: d.mode,
                  active: d.active,
                  count: d.count,
                  owned: d.owned,
                  ...(d.canManage && d.secret !== "" ? { secret: d.secret } : {}),
                }),
              );
            return {
              id: ev.id,
              code: evCode,
              title: ev.title,
              start: ev.start,
              tz: ev.tz,
              canManage: ev.canManage,
              checkedIn: ev.checkedIn,
              drops: linked,
            };
          });
          return { ok: true, data: { total: items.length, events: items } };
        } catch (err) {
          return fail(err, "Check local device state and retry poap.events.");
        }
      },
    },
    issue: {
      doc: "Issue a new city or event-linked POAP drop.",
      effect: "write",
      args: s.object({
        title: s.doc(s.string(POAP_TITLE_MAX), "POAP drop title"),
        about: s.optional(s.doc(s.string(POAP_ABOUT_MAX), "Optional description")),
        event: s.optional(s.doc(s.string(256), "Optional linked event ID, short code, or slug")),
        frame: s.optional(s.doc(s.oneOf("stamp", "badge", "date"), "Frame style (default stamp)")),
        mode: s.optional(s.doc(s.oneOf("checkin", "secret", "manual"), "Distribution mode")),
        secret: s.optional(s.doc(s.string(POAP_SECRET_MAX), "Claim secret for secret/QR mode")),
        active: s.optional(s.doc(s.boolean(), "Open for claiming (default true)")),
        imageCid: s.optional(s.doc(s.string(256), "Uploaded artwork blob CID")),
        imageType: s.optional(s.doc(s.string(128), "Uploaded artwork MIME type")),
        imageSize: s.optional(s.doc(s.int(), "Uploaded artwork size in bytes")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        key: s.string(),
        title: s.string(),
        event: s.string(),
        mode: s.oneOf("checkin", "secret", "manual"),
        frame: s.oneOf("stamp", "badge", "date"),
        active: s.boolean(),
      }),
      errs: {
        invalid: "Title, event link, or secret is invalid.",
        forbidden: "Only residents, event hosts, or coordinators can issue POAPs.",
      },
      async run(args): Promise<ActionOutcome<PoapDropMutationOutput>> {
        try {
          const snapBefore = await ops.readSnap();
          const evCodes = recordCodeMap(snapBefore.events.map((e) => e.id));
          const eventRef = resolveEventRef(args.event, snapBefore, evCodes);
          const frame: PoapFrame = args.frame ?? "stamp";
          const mode: PoapMode = args.mode ?? (eventRef ? "checkin" : "secret");
          const image = imageFromScalars(args.imageCid, args.imageType, args.imageSize, null, false);
          const id = await ops.createDrop({
            title: args.title,
            ...(args.about !== undefined ? { about: args.about } : {}),
            ...(eventRef !== "" ? { event: eventRef } : {}),
            frame,
            image,
            mode,
            ...(args.secret !== undefined ? { secret: args.secret } : {}),
            active: args.active !== false,
          });
          const snapAfter = await ops.readSnap();
          const dropCodes = recordCodeMap([...snapAfter.drops.map((d) => d.id), id]);
          const code = dropCodes.get(id) ?? shortCodeOfId(id, dropCodes);
          const sep = id.indexOf("~");
          const key = sep >= 0 ? id.slice(sep + 1) : id;
          return {
            ok: true,
            data: {
              id,
              code,
              key,
              title: args.title.trim(),
              event: eventRef,
              mode,
              frame,
              active: args.active !== false,
            },
          };
        } catch (err) {
          return fail(err, "Verify title, mode, permissions, and linked event via poap.events, then retry poap.issue.");
        }
      },
    },
    update: {
      doc: "Update an existing POAP drop by short code, slug, key, or full ID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "POAP drop short code, slug, key, or full did~key ID"),
        title: s.doc(s.string(POAP_TITLE_MAX), "Updated POAP title"),
        about: s.optional(s.doc(s.string(POAP_ABOUT_MAX), "Updated description")),
        event: s.optional(s.doc(s.string(256), "Updated linked event ID, short code, or slug")),
        frame: s.optional(s.doc(s.oneOf("stamp", "badge", "date"), "Updated frame style")),
        mode: s.optional(s.doc(s.oneOf("checkin", "secret", "manual"), "Updated distribution mode")),
        secret: s.optional(s.doc(s.string(POAP_SECRET_MAX), "Updated claim secret")),
        active: s.optional(s.doc(s.boolean(), "Open for claiming")),
        imageCid: s.optional(s.doc(s.string(256), "Updated artwork blob CID")),
        imageType: s.optional(s.doc(s.string(128), "Updated artwork MIME type")),
        imageSize: s.optional(s.doc(s.int(), "Updated artwork size in bytes")),
        clearImage: s.optional(s.doc(s.boolean(), "Clear existing artwork image")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        key: s.string(),
        title: s.string(),
        event: s.string(),
        mode: s.oneOf("checkin", "secret", "manual"),
        frame: s.oneOf("stamp", "badge", "date"),
        active: s.boolean(),
      }),
      errs: {
        not_found: "POAP not found",
        forbidden: "Only the original issuer can edit this drop.",
      },
      async run(args): Promise<ActionOutcome<PoapDropMutationOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const evCodes = recordCodeMap(snap.events.map((e) => e.id));
          const existing = resolveDropTarget(args.id, snap.drops, dropCodes);
          if (!existing) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "POAP not found",
                nextStep: "Run poap.list to find a valid POAP drop code or ID.",
              },
            };
          }
          const eventRef = args.event !== undefined ? resolveEventRef(args.event, snap, evCodes) : existing.event;
          const frame: PoapFrame = args.frame ?? existing.frame;
          const mode: PoapMode = args.mode ?? existing.mode;
          const active = args.active ?? existing.active;
          const image = imageFromScalars(args.imageCid, args.imageType, args.imageSize, existing.image, args.clearImage === true);
          await ops.updateDrop(existing.id, {
            title: args.title,
            about: args.about ?? existing.about,
            event: eventRef,
            frame,
            image,
            mode,
            secret: args.secret ?? existing.secret,
            active,
          });
          const code = dropCodes.get(existing.id) ?? shortCodeOfId(existing.id, dropCodes);
          return {
            ok: true,
            data: {
              id: existing.id,
              code,
              key: existing.key,
              title: args.title.trim(),
              event: eventRef,
              mode,
              frame,
              active,
            },
          };
        } catch (err) {
          return fail(err, "Verify issuer permissions and parameters, then retry poap.update.");
        }
      },
    },
    remove: {
      doc: "Delete a POAP drop by short code, slug, key, or full ID (original issuer only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "POAP drop short code, slug, key, or full did~key ID"),
      }),
      ret: s.object({
        removed: s.boolean(),
        id: s.string(),
        code: s.string(),
      }),
      errs: {
        not_found: "POAP not found",
        forbidden: "Only the original issuer can delete this POAP drop.",
      },
      async run({ id }): Promise<ActionOutcome<PoapRemoveOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const existing = resolveDropTarget(id, snap.drops, dropCodes);
          if (!existing) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "POAP not found",
                nextStep: "Run poap.list to verify the POAP code or ID.",
              },
            };
          }
          const { removed } = await ops.deleteDrop(existing.id);
          const code = dropCodes.get(existing.id) ?? shortCodeOfId(existing.id, dropCodes);
          return { ok: true, data: { removed, id: existing.id, code } };
        } catch (err) {
          return fail(err, "Verify you are the original issuer and retry poap.remove.");
        }
      },
    },
    claim: {
      doc: "Claim a POAP drop by short code, slug, key, or ID using event check-in or a venue secret.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "POAP drop short code, slug, key, or full did~key ID"),
        secret: s.optional(s.doc(s.string(256), "Claim secret for secret/QR drops")),
      }),
      ret: s.object({
        claimed: s.boolean(),
        alreadyOwned: s.boolean(),
        id: s.string(),
        code: s.string(),
        mode: s.oneOf("checkin", "secret", "manual"),
      }),
      errs: {
        not_found: "POAP not found",
        forbidden: "Cannot claim this POAP (not checked in, paused, manual-only, or revoked).",
        invalid: "Incorrect claim secret.",
      },
      async run(args): Promise<ActionOutcome<PoapClaimOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const drop = resolveDropTarget(args.id, snap.drops, dropCodes);
          if (!drop) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "POAP not found",
                nextStep: "Run poap.list to find the POAP code or ID.",
              },
            };
          }
          const code = dropCodes.get(drop.id) ?? shortCodeOfId(drop.id, dropCodes);
          const { claimed } = await ops.claimDrop(drop.id, args.secret ?? "");
          return {
            ok: true,
            data: {
              claimed,
              alreadyOwned: !claimed,
              id: drop.id,
              code,
              mode: drop.mode,
            },
          };
        } catch (err) {
          return fail(err, "Verify check-in status or --secret and retry poap.claim.");
        }
      },
    },
    grant: {
      doc: "Manually airdrop a POAP drop to a person by @handle, u-code, or DID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "POAP drop short code, slug, key, or full did~key ID"),
        who: s.doc(s.text(256), "Recipient @handle, u-code, or did:..."),
        note: s.optional(s.doc(s.string(200), "Optional airdrop note")),
      }),
      ret: s.object({
        granted: s.boolean(),
        id: s.string(),
        code: s.string(),
        who: s.string(),
      }),
      errs: {
        not_found: "POAP or recipient not found.",
        forbidden: "Only the issuer or a coordinator can airdrop this POAP.",
        invalid: "Enter a valid identity DID.",
      },
      async run(args): Promise<ActionOutcome<PoapGrantOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const drop = resolveDropTarget(args.id, snap.drops, dropCodes);
          if (!drop) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "POAP not found",
                nextStep: "Run poap.list to inspect available POAP drop codes.",
              },
            };
          }
          const targetDid = await resolvePersonDid(args.who, snap, drop, ops);
          if (!targetDid?.startsWith("did:")) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "who",
                retryable: false,
                messageKey: "Enter a valid identity DID.",
                nextStep: "Pass a resident @handle, u-code, or full did:zu:... identifier.",
              },
            };
          }
          await ops.grantDrop(drop.id, targetDid, args.note ?? "");
          const code = dropCodes.get(drop.id) ?? shortCodeOfId(drop.id, dropCodes);
          return { ok: true, data: { granted: true, id: drop.id, code, who: targetDid } };
        } catch (err) {
          return fail(err, "Verify issuer permissions and recipient identity, then retry poap.grant.");
        }
      },
    },
    revoke: {
      doc: "Revoke a POAP drop from a holder by @handle, u-code, or DID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "POAP drop short code, slug, key, or full did~key ID"),
        who: s.doc(s.text(256), "Holder @handle, u-code, or did:..."),
      }),
      ret: s.object({
        revoked: s.boolean(),
        id: s.string(),
        code: s.string(),
        who: s.string(),
      }),
      errs: {
        not_found: "POAP not found",
        forbidden: "Only the issuer or a coordinator can revoke this POAP.",
        invalid: "Enter a valid identity DID.",
      },
      async run(args): Promise<ActionOutcome<PoapRevokeOutput>> {
        try {
          const snap = await ops.readSnap();
          const dropCodes = recordCodeMap(snap.drops.map((d) => d.id));
          const drop = resolveDropTarget(args.id, snap.drops, dropCodes);
          if (!drop) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "POAP not found",
                nextStep: "Run poap.list to inspect available POAP drop codes.",
              },
            };
          }
          const targetDid = await resolvePersonDid(args.who, snap, drop, ops);
          if (!targetDid?.startsWith("did:")) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "who",
                retryable: false,
                messageKey: "Enter a valid identity DID.",
                nextStep: "Pass a holder @handle, u-code, or full did:zu:... identifier.",
              },
            };
          }
          await ops.revokeDrop(drop.id, targetDid);
          const code = dropCodes.get(drop.id) ?? shortCodeOfId(drop.id, dropCodes);
          return { ok: true, data: { revoked: true, id: drop.id, code, who: targetDid } };
        } catch (err) {
          return fail(err, "Verify issuer permissions and holder identity, then retry poap.revoke.");
        }
      },
    },
    uploadImage: {
      doc: "Store POAP artwork image bytes (Uint8Array) in local blob storage and return its CID.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(1_500_000), "Image bytes (at most 1.5 MB)"),
        type: s.doc(s.text(128), "Image MIME type such as image/png"),
      }),
      ret: imageSchema,
      errs: {
        invalid: "Only image files are supported.",
      },
      async run(args): Promise<ActionOutcome<PoapUploadImageOutput>> {
        try {
          const img = await ops.uploadImage({ bytes: args.bytes, type: args.type });
          return { ok: true, data: img };
        } catch (err) {
          return fail(err, "Pass valid image bytes (<= 1.5 MB) and image/* MIME type.");
        }
      },
    },
    drawArt: {
      doc: "Generate 4 square POAP artwork candidates using the city's art service.",
      effect: "write",
      args: s.object({
        prompt: s.doc(s.string(POAP_PROMPT_MAX), "Artwork generation prompt"),
      }),
      ret: s.object({
        images: s.array(imageSchema),
      }),
      errs: {
        invalid: "Enter an artwork prompt first.",
        unavailable: "Artwork drawing is not enabled in this city.",
      },
      async run(args): Promise<ActionOutcome<PoapDrawArtOutput>> {
        try {
          const images = await ops.drawArt(args.prompt);
          return { ok: true, data: { images } };
        } catch (err) {
          return fail(err, "Verify svc.art is enabled in this city and pass a non-empty --prompt.");
        }
      },
    },
  });
}

export type PoapCommands = ReturnType<typeof poapCommands>;
