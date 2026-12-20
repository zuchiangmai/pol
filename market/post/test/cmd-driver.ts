import { type DeckChapter, unwrapOutcome } from "@pol/app-kit";
import type {
  AccountOwner,
  ConnectPlatformInput,
  CreateDeckDraftInput,
  DraftTarget,
  EventDraftInput,
  MaterialPrefs,
  MediaAttachment,
  MediaOrigin,
  PostDraft,
  PostModel,
  PublishOutcome,
  RecordManualPublishInput,
  ReplyEntry,
  SetAccountGrantInput,
  SocialPlatform,
  TapeQuote,
} from "../src/model.ts";
import { creditsOf } from "../src/model.ts";

interface UploadMediaOptions {
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly durationMs?: number;
  readonly width?: number;
  readonly height?: number;
  readonly size?: number;
}

export interface PostDriver {
  readonly sources: PostModel["sources"];
  readonly commands: PostModel["commands"];
  createDraft(initialText?: string | readonly string[], scheduledAt?: number, targets?: readonly DraftTarget[]): Promise<string>;
  saveDraft(draft: PostDraft): Promise<void>;
  duplicateDraft(draftId: string): Promise<string>;
  deleteDraft(draftId: string): Promise<void>;
  togglePinDraft(draftId: string): Promise<void>;
  setSlotTimes(times: readonly string[]): Promise<void>;
  uploadMedia(bytes: Uint8Array, mime: string, alt?: string, opts?: UploadMediaOptions): Promise<MediaAttachment>;
  publishDraft(input: { readonly draftId: string; readonly insSlides?: readonly MediaAttachment[] }): Promise<PublishOutcome>;
  scheduleDraft(input: {
    readonly draftId: string;
    readonly runAt: number;
    readonly insSlides?: readonly MediaAttachment[];
  }): Promise<{ readonly sentCount: number; readonly errors: readonly string[] }>;
  unscheduleDraft(draftId: string): Promise<void>;
  takeDownNote(key: string): Promise<void>;
  refreshConnections(): Promise<void>;
  startPlatformAuth(
    platform: SocialPlatform,
    owner?: AccountOwner,
    returnTo?: string,
  ): Promise<{ readonly kind: string; readonly url?: string }>;
  connectPlatform(platform: SocialPlatform, input: ConnectPlatformInput): Promise<void>;
  disconnectPlatform(
    platform: SocialPlatform,
    account?: { readonly owner: AccountOwner; readonly id: string; readonly holder?: string },
  ): Promise<void>;
  setAccountGrant(input: SetAccountGrantInput): Promise<void>;
  revokeAccountGrant(account: {
    readonly platform: SocialPlatform;
    readonly owner: AccountOwner;
    readonly id: string;
    readonly holder?: string;
    readonly handle?: string;
    readonly name?: string;
  }): Promise<void>;
  refreshReplies(opts?: { readonly force?: boolean }): Promise<void>;
  sendReply(entry: ReplyEntry, text: string): Promise<void>;
  markRepliesSeen(uids: readonly string[]): Promise<void>;
  polishSegment(text: string, mode: "polish" | "continue" | "article"): Promise<string>;
  polishArticle(draftId: string): Promise<{ readonly id: string; readonly title: string; readonly blockCount: number }>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  updateMaterialPrefs(patch: Partial<MaterialPrefs>): Promise<void>;
  createDraftFromRefs(refs: readonly string[], eventRef?: string): Promise<string>;
  createEventDraft(input: EventDraftInput): Promise<string>;
  splitTextToSegments(title: string, text: string): Promise<readonly string[]>;
  loadDeckChapters(itemId: string, preferredLang?: string): Promise<readonly DeckChapter[]>;
  createDraftFromDeck(input: CreateDeckDraftInput): Promise<string>;
  stageDraftMedia(draftId: string): Promise<Readonly<Record<string, string>>>;
  recordManualPublish(input: RecordManualPublishInput): Promise<string>;
  pushXArticleDraft(
    draftId: string,
    target?: DraftTarget,
  ): Promise<{ readonly id: string; readonly url: string; readonly handle?: string }>;
}

export function drivePost(model: PostModel): PostDriver {
  const c = model.commands;
  return {
    sources: model.sources,
    commands: c,
    async createDraft(initialText, scheduledAt, targets) {
      return (
        await unwrapOutcome(
          c.create.run({
            ...(typeof initialText === "string" ? { text: initialText } : Array.isArray(initialText) ? { segments: initialText } : {}),
            ...(scheduledAt !== undefined ? { scheduledAt } : {}),
            ...(targets !== undefined ? { targets } : {}),
          }),
        )
      ).id;
    },
    async saveDraft(draft) {
      await unwrapOutcome(
        c.update.run({
          id: draft.id,
          clearCredits: true,
          ...creditsOf(draft),
          ...(draft.format !== undefined ? { format: draft.format } : {}),
          ...(draft.title !== undefined ? { title: draft.title } : {}),
          ...(draft.subtitle !== undefined ? { subtitle: draft.subtitle } : {}),
          ...(draft.lead !== undefined ? { lead: draft.lead } : {}),
          ...(draft.blocks !== undefined ? { blocks: draft.blocks } : {}),
          segments: draft.segments,
          targets: draft.targets,
          channel: draft.channel,
          insDark: draft.insDark,
          insTheme: draft.insTheme,
          insCover: draft.insCover,
          insFrame: draft.insFrame,
          xNumbered: draft.xNumbered,
          caption: draft.caption,
          tag: draft.tag,
          pinned: draft.pinned,
          ...(draft.scheduledAt !== undefined ? { scheduledAt: draft.scheduledAt } : {}),
          ...(draft.event !== undefined ? { event: draft.event } : {}),
          ...(draft.from !== undefined ? { from: draft.from } : {}),
          ...(draft.outcomes !== undefined ? { outcomes: draft.outcomes } : {}),
          ...(draft.submitted !== undefined ? { submitted: draft.submitted } : {}),
          ...(draft.withdrawn !== undefined ? { withdrawn: draft.withdrawn } : {}),
        }),
      );
    },
    async duplicateDraft(draftId) {
      return (await unwrapOutcome(c.duplicate.run({ id: draftId }))).id;
    },
    async deleteDraft(draftId) {
      await unwrapOutcome(c.remove.run({ id: draftId }));
    },
    async togglePinDraft(draftId) {
      await unwrapOutcome(c.togglePin.run({ id: draftId }));
    },
    async setSlotTimes(times) {
      await unwrapOutcome(c.setSlotTimes.run({ times }));
    },
    uploadMedia(bytes, mime, alt, opts) {
      return unwrapOutcome(
        c.uploadMedia.run({
          bytes,
          mime,
          ...(alt !== undefined ? { alt } : {}),
          ...(opts?.origin !== undefined ? { origin: opts.origin } : {}),
          ...(opts?.fromRef !== undefined ? { fromRef: opts.fromRef } : {}),
          ...(opts?.posterCid !== undefined ? { posterCid: opts.posterCid } : {}),
          ...(opts?.posterMime !== undefined ? { posterMime: opts.posterMime } : {}),
          ...(opts?.durationMs !== undefined ? { durationMs: opts.durationMs } : {}),
          ...(opts?.width !== undefined ? { width: opts.width } : {}),
          ...(opts?.height !== undefined ? { height: opts.height } : {}),
          ...(opts?.size !== undefined ? { size: opts.size } : {}),
        }),
      );
    },
    publishDraft({ draftId, insSlides }) {
      return unwrapOutcome(c.publish.run({ id: draftId, ...(insSlides !== undefined ? { insSlides } : {}) }));
    },
    async scheduleDraft({ draftId, runAt, insSlides }) {
      const out = await unwrapOutcome(c.schedule.run({ id: draftId, runAt, ...(insSlides !== undefined ? { insSlides } : {}) }));
      return { sentCount: out.sentCount, errors: out.errors };
    },
    async unscheduleDraft(draftId) {
      await unwrapOutcome(c.unschedule.run({ id: draftId }));
    },
    async takeDownNote(key) {
      await unwrapOutcome(c.takeDown.run({ id: key }));
    },
    async refreshConnections() {
      await unwrapOutcome(c.refreshConnections.run({}));
    },
    startPlatformAuth(platform, owner, returnTo) {
      return unwrapOutcome(
        c.startAuth.run({
          platform,
          ...(owner !== undefined ? { owner } : {}),
          ...(returnTo !== undefined ? { returnTo } : {}),
        }),
      );
    },
    async connectPlatform(platform, input) {
      await unwrapOutcome(c.connect.run({ platform, ...input }));
    },
    async disconnectPlatform(platform, account) {
      await unwrapOutcome(
        c.disconnect.run({
          platform,
          ...(account ? { owner: account.owner, id: account.id, ...(account.holder ? { holder: account.holder } : {}) } : {}),
        }),
      );
    },
    async setAccountGrant(input) {
      await unwrapOutcome(c.setGrant.run(input));
    },
    async revokeAccountGrant(account) {
      await unwrapOutcome(c.revokeGrant.run(account));
    },
    async refreshReplies(opts) {
      await unwrapOutcome(c.refreshReplies.run(opts ?? {}));
    },
    async sendReply(entry, text) {
      await unwrapOutcome(
        c.sendReply.run({
          uid: entry.uid,
          text,
          platform: entry.platform,
          id: entry.id,
          postId: entry.postId,
          ...(entry.owner !== undefined ? { owner: entry.owner } : {}),
          ...(entry.holder !== undefined ? { holder: entry.holder } : {}),
          ...(entry.account !== undefined ? { account: entry.account } : {}),
        }),
      );
    },
    async markRepliesSeen(uids) {
      await unwrapOutcome(c.markRepliesSeen.run({ uids }));
    },
    async polishSegment(text, mode) {
      return (await unwrapOutcome(c.polish.run({ text, mode }))).text;
    },
    async polishArticle(draftId) {
      return await unwrapOutcome(c.polishArticle.run({ id: draftId }));
    },
    async loadTapeQuotes(itemId) {
      return (await unwrapOutcome(c.loadTapeQuotes.run({ itemId }))).quotes;
    },
    async updateMaterialPrefs(patch) {
      await unwrapOutcome(c.updateMaterialPrefs.run(patch));
    },
    async createDraftFromRefs(refs, eventRef) {
      return (await unwrapOutcome(c.createFromRefs.run({ refs, ...(eventRef !== undefined ? { eventRef } : {}) }))).id;
    },
    async createEventDraft(input) {
      return (await unwrapOutcome(c.createEventDraft.run(input))).id;
    },
    async splitTextToSegments(title, text) {
      return (await unwrapOutcome(c.splitText.run({ title, text }))).segments;
    },
    async loadDeckChapters(itemId, preferredLang) {
      return (await unwrapOutcome(c.loadDeckChapters.run({ itemId, ...(preferredLang !== undefined ? { preferredLang } : {}) }))).chapters;
    },
    async createDraftFromDeck(input) {
      const slideTexts: Record<string, string> = {};
      if (input.slideTexts) {
        for (const [k, v] of Object.entries(input.slideTexts)) slideTexts[String(k)] = v;
      }
      return (
        await unwrapOutcome(
          c.createFromDeck.run({
            itemId: input.itemId,
            format: input.format,
            ...(input.slides ? { slides: input.slides } : {}),
            ...(Object.keys(slideTexts).length > 0 ? { slideTexts } : {}),
            ...(input.targets ? { targets: input.targets } : {}),
            ...(input.preferredLang ? { preferredLang: input.preferredLang } : {}),
            ...(input.exactLang ? { exactLang: true } : {}),
          }),
        )
      ).id;
    },
    async stageDraftMedia(draftId) {
      return (await unwrapOutcome(c.stageMedia.run({ id: draftId }))).urls;
    },
    async recordManualPublish(input) {
      return (
        await unwrapOutcome(
          c.recordManualPublish.run({
            id: input.draftId,
            platform: input.platform,
            url: input.url,
            ...(input.handle ? { handle: input.handle } : {}),
            ...(input.owner ? { owner: input.owner } : {}),
          }),
        )
      ).key;
    },
    async pushXArticleDraft(draftId, target) {
      return await unwrapOutcome(c.pushXDraft.run({ id: draftId, ...(target ? { target } : {}) }));
    },
  };
}
