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
  type PoapSnap,
} from "./model.ts";
import { Claims, type DropBody, Drops, Grants } from "./records.ts";
import { poapUnit } from "./units.ts";

/** Context required by the POAP domain plugin. */
export type PoapCtx = AppContext<(typeof PAGE_SERVICES)[number] | "files", "svc.art" | "domain.events">;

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

/** Builds the POAP domain model over local projections, files, and optional `svc.art`. */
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
    if (me === "") throw refusal("请先登录身份后再操作");
    return { me, city: view.did };
  };

  const resolveFileRef = async (image: PoapImage | null | undefined): Promise<FileRef | undefined> => {
    if (!image) return undefined;
    const cached = knownFiles.get(image.cid);
    if (cached) return cached;
    const bytes = await ctx.files.read(image.cid);
    if (!bytes) throw refusal("未能读取纪念章图像，请重新上传");
    const put = await ctx.files.put(bytes, image.type || "image/png");
    knownFiles.set(put.cid, put.ref);
    return put.ref;
  };

  const buildBody = async (draft: PoapDropDraft, eventRef: string): Promise<DropBody> => {
    const title = clip(draft.title, POAP_TITLE_MAX);
    if (title === "") throw refusal("请先填写纪念章名称");
    const about = clip(draft.about ?? "", POAP_ABOUT_MAX);
    const mode: PoapMode = draft.mode;
    if (mode === "checkin" && eventRef === "") {
      throw refusal("仅关联活动的纪念章可使用签到领取模式");
    }
    const secret = clip(draft.secret ?? "", POAP_SECRET_MAX);
    if (mode === "secret" && secret === "") {
      throw refusal("口令 / 扫码模式请先设置领取口令");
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
      if (!snapNow.city?.canIssueCity) throw refusal("仅本城居民或协调者可发行城邦纪念章");
      return;
    }
    const ev = snapNow.events.find((e) => e.id === eventRef);
    const view = ctx.city.source.getSnapshot();
    const isCoord = view.me !== undefined && view.holders.coordinator.includes(view.me);
    if (!isCoord && !ev?.canManage) throw refusal("仅活动发起人或协调者可发行此活动纪念章");
  };

  const waitPause = async (ms: number): Promise<void> => {
    if (ctx.clock.pause) await ctx.clock.pause(ms);
  };

  return {
    sources: { poap },
    async createDrop(draft) {
      await localReady(slice);
      poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const eventRef = (draft.event ?? "").trim();
      guardManageEvent(eventRef);
      const body = await buildBody(draft, eventRef);
      const key = newKey(ctx.clock.now(), body.title);
      await Drops.put(ctx.store, { key, to: city, body });
      return ref(me, key);
    },
    async updateDrop(dropId, draft) {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const existing = snapNow.drops.find((d) => d.id === dropId);
      const meta = dropRecords.get(dropId);
      if (!existing || !meta) throw refusal("找不到这枚纪念章");
      if (!existing.canManage) throw refusal("无权修改这枚纪念章");
      if (meta.by !== me) throw refusal("仅发行者本人可修改原配置，你仍可空投或新建一枚");
      const eventRef = (draft.event ?? existing.event).trim();
      guardManageEvent(eventRef);
      const body = await buildBody(draft, eventRef);
      await Drops.put(ctx.store, { key: meta.key, to: city, body });
      return true;
    },
    async deleteDrop(dropId) {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const existing = snapNow.drops.find((d) => d.id === dropId);
      const meta = dropRecords.get(dropId);
      if (!existing || !meta) return false;
      if (!existing.canManage || meta.by !== me) throw refusal("仅发行者本人可删除纪念章配置");
      await Drops.remove(ctx.store, { key: meta.key, to: city });
      return true;
    },
    async claim(dropId, secret = "") {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { me, city } = requireSignedIn();
      const drop = snapNow.drops.find((d) => d.id === dropId);
      if (!drop) throw refusal("找不到这枚纪念章");
      if (!drop.active) throw refusal("这枚纪念章已暂停领取");
      if (drop.owned) return false;
      if (drop.revoked) throw refusal("这枚纪念章已被发起人撤销");
      if (drop.mode === "manual") throw refusal("这枚纪念章由发行人手动空投");
      if (drop.mode === "checkin") {
        const ev = snapNow.events.find((e) => e.id === drop.event);
        if (!ev?.checkedIn) throw refusal("请先完成本场活动签到后再领取");
        await Claims.put(ctx.store, { key: drop.id, to: city, body: {} });
        return true;
      }
      const rawDrop = slice.getSnapshot().drops.find((d) => ref(d.by, d.key) === drop.id);
      const expected = rawDrop?.body.secret ?? "";
      const entered = clip(secret, POAP_SECRET_MAX);
      if (entered === "" || normCode(entered) !== normCode(expected)) {
        throw refusal("领取口令不正确");
      }
      if (me === "") throw refusal("请先登录身份后再操作");
      await Claims.put(ctx.store, { key: drop.id, to: city, body: { code: entered } });
      return true;
    },
    async grant(dropId, who, note = "") {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { city } = requireSignedIn();
      const drop = snapNow.drops.find((d) => d.id === dropId);
      if (!drop) throw refusal("找不到这枚纪念章");
      if (!drop.canManage) throw refusal("仅发行人或协调者可空投纪念章");
      const target = who.trim();
      if (!target.startsWith("did:")) throw refusal("请输入有效的身份 DID");
      const trimmedNote = clip(note, 200);
      await Grants.put(ctx.store, {
        key: `${drop.id}~${target}`,
        to: city,
        body: { drop: drop.id, who: target, ok: true, ...(trimmedNote ? { note: trimmedNote } : {}) },
      });
      return true;
    },
    async revoke(dropId, who) {
      await localReady(slice);
      const snapNow = poap.getSnapshot();
      const { city } = requireSignedIn();
      const drop = snapNow.drops.find((d) => d.id === dropId);
      if (!drop) throw refusal("找不到这枚纪念章");
      if (!drop.canManage) throw refusal("仅发行人或协调者可撤销纪念章");
      const target = who.trim();
      if (!target.startsWith("did:")) throw refusal("请输入有效的身份 DID");
      await Grants.put(ctx.store, {
        key: `${drop.id}~${target}`,
        to: city,
        body: { drop: drop.id, who: target, ok: false },
      });
      return true;
    },
    async uploadImage(picture) {
      if (!/^image\//.test(picture.type)) throw refusal("仅支持图片文件");
      const keptFile = await ctx.files.put(picture.bytes, picture.type);
      knownFiles.set(keptFile.cid, keptFile.ref);
      return { cid: keptFile.cid, type: keptFile.ref.mime, size: Number(keptFile.ref.size) };
    },
    async drawArt(prompt) {
      const art = ctx["svc.art"];
      if (!art) throw refusal("本城尚未启用纪念章绘制");
      const clean = clip(prompt, POAP_PROMPT_MAX);
      if (clean === "") throw refusal("请先填写画面描述");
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
      throw refusal("绘制超时，请稍后再试");
    },
  };
}
