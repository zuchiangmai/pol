import {
  type AppContext,
  cell,
  type DomainCalendarSnap,
  deriveKept,
  domainCalendarOf,
  type FileRef,
  fileCid,
  localReady,
  newKey,
  type PAGE_SERVICES,
  ref,
  refusal,
} from "@pol/app-kit";
import { poapCommands } from "./commands.ts";
import { type DropPath, foldPoap, normCode } from "./fold.ts";
import {
  POAP_ABOUT_MAX,
  POAP_PROMPT_MAX,
  POAP_SECRET_MAX,
  POAP_TITLE_MAX,
  type PoapDropDraft,
  type PoapImage,
  type PoapMode,
  type PoapModel,
  type PoapPictureInput,
  type PoapSnap,
} from "./model.ts";
import { Claims, type DropBody, Drops, Grants } from "./records.ts";
import { poapUnit } from "./units.ts";

export type PoapCtx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.art" | "domain.events" | "garden">;

const EMPTY_POAP: PoapSnap = {
  loaded: false,
  me: "",
  city: null,
  artAvailable: false,
  drops: [],
  events: [],
  marks: new Map(),
};

const clip = (s: string, max: number): string => [...s.trim()].slice(0, max).join("").trim();

const ART_POLL_MAX = 60;
const ART_POLL_MS = 1_500;

export function poapOf(ctx: PoapCtx): PoapModel {
  const cityDid = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const slice = ctx.projections.register(poapUnit(cityDid, sharedCalendar === undefined));
  void ctx.city.refresh().catch(() => undefined);

  const knownFiles = new Map<string, FileRef>();
  let dropRecords: ReadonlyMap<string, DropPath> = new Map();

  const poap = deriveKept(EMPTY_POAP, [slice, slice.status, ctx.city.source, calendarSource], (prev, data, status, view, cal): PoapSnap => {
    if (!status.ready || (sharedCalendar !== undefined && !cal.ready)) return prev;
    const folded = foldPoap(
      data,
      view,
      sharedCalendar ? { happenings: cal.happenings, ...(cal.unchecked ? { unchecked: cal.unchecked } : {}) } : undefined,
    );
    for (const file of folded.files) knownFiles.set(fileCid(file), file);
    dropRecords = folded.paths;
    const next: PoapSnap = {
      loaded: true,
      me: folded.me,
      city: folded.city,
      artAvailable: Boolean(ctx["svc.art"]),
      drops: folded.drops,
      events: folded.events,
      marks: folded.marks,
    };
    return next;
  });

  const requireSignedIn = (): { readonly me: string; readonly city: string } => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    if (me === "") throw refusal("Sign in first.");
    return { me, city: view.did };
  };

  const resolveFileRef = async (image: PoapImage | null | undefined): Promise<FileRef | undefined> => {
    if (!image) return undefined;
    const cached = knownFiles.get(image.cid);
    if (cached) return cached;
    const bytes = await ctx.files.read(image.cid);
    if (!bytes) throw refusal("Could not read artwork image. Please upload again.");
    const put = await ctx.files.put(bytes, image.type || "image/png");
    knownFiles.set(put.cid, put.ref);
    return put.ref;
  };

  const buildBody = async (draft: PoapDropDraft, eventRef: string): Promise<DropBody> => {
    const title = clip(draft.title, POAP_TITLE_MAX);
    if (title === "") throw refusal("Enter a POAP title first.");
    const about = clip(draft.about ?? "", POAP_ABOUT_MAX);
    const mode: PoapMode = draft.mode;
    if (mode === "checkin" && eventRef === "") {
      throw refusal("Check-in mode requires a linked event.");
    }
    const secret = clip(draft.secret ?? "", POAP_SECRET_MAX);
    if (mode === "secret" && secret === "") {
      throw refusal("Set a claim secret for secret/QR mode.");
    }
    const imageRef = await resolveFileRef(draft.image);
    return {
      title,
      ...(about ? { about } : {}),
      ...(eventRef ? { event: eventRef } : {}),
      frame: draft.frame,
      ...(imageRef ? { image: imageRef } : {}),
      mode,
      ...(mode === "secret" ? { secret } : {}),
      active: draft.active !== false,
    };
  };

  const guardManageEvent = (eventRef: string): void => {
    const snapNow = poap.getSnapshot();
    if (eventRef === "") {
      if (!snapNow.city?.canIssueCity) throw refusal("Only residents or coordinators can issue city POAPs.");
      return;
    }
    const ev = snapNow.events.find((e) => e.id === eventRef);
    const view = ctx.city.source.getSnapshot();
    const isCoord = view.me !== undefined && view.holders.coordinator.includes(view.me);
    if (!isCoord && !ev?.canManage) throw refusal("Only event hosts or coordinators can issue this event POAP.");
  };

  const waitPause = async (ms: number): Promise<void> => {
    if (ctx.clock.pause) await ctx.clock.pause(ms);
  };

  const createDrop = async (draft: PoapDropDraft): Promise<string> => {
    await localReady(slice);
    poap.getSnapshot();
    const { me, city } = requireSignedIn();
    const eventRef = (draft.event ?? "").trim();
    guardManageEvent(eventRef);
    const body = await buildBody(draft, eventRef);
    const key = newKey(ctx.clock.now(), body.title);
    await Drops.put(ctx.store, { key, to: city, body });
    return ref(me, key);
  };

  const updateDrop = async (dropId: string, draft: PoapDropDraft): Promise<boolean> => {
    await localReady(slice);
    const snapNow = poap.getSnapshot();
    const { me, city } = requireSignedIn();
    const existing = snapNow.drops.find((d) => d.id === dropId);
    const meta = dropRecords.get(dropId);
    if (!existing || !meta) throw refusal("POAP not found");
    if (!existing.canManage) throw refusal("You do not have permission to edit this POAP.");
    if (meta.by !== me) throw refusal("Only the original issuer can edit this drop; you can still airdrop or create a new one.");
    const eventRef = (draft.event ?? existing.event).trim();
    guardManageEvent(eventRef);
    const body = await buildBody(draft, eventRef);
    await Drops.put(ctx.store, { key: meta.key, to: city, body });
    return true;
  };

  const deleteDrop = async (dropId: string): Promise<boolean> => {
    await localReady(slice);
    const snapNow = poap.getSnapshot();
    const { me, city } = requireSignedIn();
    const existing = snapNow.drops.find((d) => d.id === dropId);
    const meta = dropRecords.get(dropId);
    if (!existing || !meta) return false;
    if (!existing.canManage || meta.by !== me) throw refusal("Only the original issuer can delete this POAP drop.");
    await Drops.remove(ctx.store, { key: meta.key, to: city });
    return true;
  };

  const claim = async (dropId: string, secret = ""): Promise<boolean> => {
    await localReady(slice);
    const snapNow = poap.getSnapshot();
    const { me, city } = requireSignedIn();
    const drop = snapNow.drops.find((d) => d.id === dropId);
    if (!drop) throw refusal("POAP not found");
    if (!drop.active) throw refusal("Claiming is currently paused for this POAP.");
    if (drop.owned) return false;
    if (drop.revoked) throw refusal("The host has revoked this keepsake");
    if (drop.mode === "manual") throw refusal("This POAP is distributed manually by its issuer.");
    if (drop.mode === "checkin") {
      const ev = snapNow.events.find((e) => e.id === drop.event);
      if (!ev?.checkedIn) throw refusal("Check in to the event before claiming.");
      await Claims.put(ctx.store, { key: drop.id, to: city, body: {} });
      return true;
    }
    const rawDrop = slice.getSnapshot().drops.find((d) => ref(d.by, d.key) === drop.id);
    const expected = rawDrop?.body.secret ?? "";
    const entered = clip(secret, POAP_SECRET_MAX);
    if (entered === "" || normCode(entered) !== normCode(expected)) {
      throw refusal("Incorrect claim secret.");
    }
    if (me === "") throw refusal("Sign in first.");
    await Claims.put(ctx.store, { key: drop.id, to: city, body: { code: entered } });
    return true;
  };

  const grant = async (dropId: string, who: string, note = ""): Promise<boolean> => {
    await localReady(slice);
    const snapNow = poap.getSnapshot();
    const { city } = requireSignedIn();
    const drop = snapNow.drops.find((d) => d.id === dropId);
    if (!drop) throw refusal("POAP not found");
    if (!drop.canManage) throw refusal("Only the issuer or a coordinator can airdrop this POAP.");
    const target = who.trim();
    if (!target.startsWith("did:")) throw refusal("Enter a valid identity DID.");
    const trimmedNote = clip(note, 200);
    await Grants.put(ctx.store, {
      key: `${drop.id}~${target}`,
      to: city,
      body: { drop: drop.id, who: target, ok: true, ...(trimmedNote ? { note: trimmedNote } : {}) },
    });
    return true;
  };

  const revoke = async (dropId: string, who: string): Promise<boolean> => {
    await localReady(slice);
    const snapNow = poap.getSnapshot();
    const { city } = requireSignedIn();
    const drop = snapNow.drops.find((d) => d.id === dropId);
    if (!drop) throw refusal("POAP not found");
    if (!drop.canManage) throw refusal("Only the issuer or a coordinator can revoke this POAP.");
    const target = who.trim();
    if (!target.startsWith("did:")) throw refusal("Enter a valid identity DID.");
    await Grants.put(ctx.store, {
      key: `${drop.id}~${target}`,
      to: city,
      body: { drop: drop.id, who: target, ok: false },
    });
    return true;
  };

  const uploadImage = async (picture: PoapPictureInput): Promise<PoapImage> => {
    if (!/^image\//.test(picture.type)) throw refusal("Only image files are supported.");
    const keptFile = await ctx.files.put(picture.bytes, picture.type);
    knownFiles.set(keptFile.cid, keptFile.ref);
    return { cid: keptFile.cid, type: keptFile.ref.mime, size: Number(keptFile.ref.size) };
  };

  const drawArt = async (prompt: string): Promise<readonly PoapImage[]> => {
    const art = ctx["svc.art"];
    if (!art) throw refusal("Artwork drawing is not enabled in this city.");
    const clean = clip(prompt, POAP_PROMPT_MAX);
    if (clean === "") throw refusal("Enter an artwork prompt first.");
    const { job } = await art.call("start", { prompt: clean, n: 4, aspect: "1:1" });
    for (let i = 0; i < ART_POLL_MAX; i++) {
      const res = await art.call("get", { job });
      if (res.done) {
        const out: PoapImage[] = [];
        for (const pic of res.pictures) {
          const fileRef: FileRef = { $type: "blob", ref: pic.ref, mime: pic.mime, size: pic.size };
          const cid = fileCid(fileRef);
          knownFiles.set(cid, fileRef);
          out.push({ cid, type: pic.mime, size: Number(pic.size) });
        }
        if (out.length === 0 && res.failed) throw refusal(res.failed);
        return out;
      }
      await waitPause(ART_POLL_MS);
    }
    throw refusal("Artwork generation timed out. Please try again.");
  };

  const commands = poapCommands({
    async readSnap() {
      await localReady(slice);
      return poap.getSnapshot();
    },
    ...(ctx.garden ? { resolveHandle: (handle: string) => ctx.garden?.find(handle) ?? Promise.resolve(undefined) } : {}),
    createDrop,
    async updateDrop(dropId, draft) {
      await updateDrop(dropId, draft);
    },
    async deleteDrop(dropId) {
      return { removed: await deleteDrop(dropId) };
    },
    async claimDrop(dropId, secret) {
      return { claimed: await claim(dropId, secret) };
    },
    async grantDrop(dropId, who, note) {
      await grant(dropId, who, note);
    },
    async revokeDrop(dropId, who) {
      await revoke(dropId, who);
    },
    uploadImage,
    drawArt,
  });

  return {
    sources: { poap },
    commands,
    createDrop,
    updateDrop,
    deleteDrop,
    claim,
    grant,
    revoke,
    uploadImage,
    drawArt,
  };
}
