import { ARCHIVE_TEXT_KINDS, ARCHIVE_TEXT_LIMIT } from "@pol/app-kit";
import type { Storage } from "@pol/host";
import { asArray } from "@pol/svc-kit";
import { bodyCid } from "@pol/zu";
import { buildArchivePublishRecord, buildNoticePublishRecord, verifyLivePassCall } from "./city-pass.ts";
import type { AgentJobRow } from "./store.ts";
import type { AgentTool, BuiltinToolOptions, PublicationType, ToolRunContext } from "./tools.ts";

type RecordContent = ReturnType<typeof buildNoticePublishRecord>;
type ReviewHost = {
  city: string;
  storage: Storage | undefined;
  canSign: boolean;
  isCoordinator: (actor: string) => boolean;
};

function publisher(
  definition: Pick<AgentTool, "name" | "description" | "parameters"> & {
    type: PublicationType;
    call: string;
    build(
      input: Record<string, unknown>,
      source: { job: string; bot?: string; key?: string },
      via: { agent: string; cap: string },
    ): RecordContent | { published: false; error: string };
  },
) {
  const { type, build } = definition;
  const review = {
    changedInput: "The content has changed. Review the updated publication before approving.",
    prepare(host: ReviewHost, job: AgentJobRow, input: Record<string, unknown>) {
      if (!host.storage || !host.canSign || !job.holder || !job.cap) {
        return { block: JSON.stringify({ published: false, denied: true, error: "city signer or pass is unavailable" }) };
      }
      if (job.owner !== host.city || !host.isCoordinator(job.payer)) {
        return { block: JSON.stringify({ published: false, denied: true, error: "The requester no longer has permission to publish." }) };
      }
      let built: ReturnType<typeof build>;
      try {
        built = build(input, source(input, job.id, job.bot), { agent: job.holder, cap: job.cap });
      } catch (err) {
        return { block: JSON.stringify({ published: false, error: err instanceof Error ? err.message : String(err) }) };
      }
      if ("error" in built) return { block: JSON.stringify(built) };
      return { targetKey: built.key, priorCid: host.storage.existing(host.city)?.current(type, built.key)?.cid.toString() ?? null };
    },
  };
  return { ...definition, review };
}

function source(input: Record<string, unknown>, job: string, bot: string | undefined) {
  return { job, ...(bot ? { bot } : {}), ...(typeof input.key === "string" ? { key: input.key } : {}) };
}

const records = [
  publisher({
    name: "publish_city_notice",
    description:
      "Publish a public notice/post record signed by the city key when this session holds a live city cap/grant pass allowing agent/publish-notice.",
    parameters: {
      type: "object",
      required: ["text"],
      properties: {
        title: { type: "string", description: "Optional notice title (max 80 chars)." },
        text: { type: "string", description: "Notice body text (max 4000 chars)." },
        pinned: { type: "boolean", description: "Whether to pin this notice." },
        key: { type: "string", description: "Optional record key." },
      },
    },
    type: "notice/post",
    call: "publish-notice",
    build(input, source, via) {
      const text = typeof input.text === "string" ? input.text : "";
      const title = typeof input.title === "string" ? input.title : undefined;
      const pinned = input.pinned === true;
      if (text.trim().length > 4000 || (title?.trim().length ?? 0) > 80) {
        return { published: false, error: "This notice is too long. Review it before publishing." };
      }
      return buildNoticePublishRecord(
        {
          text,
          ...(title !== undefined ? { title } : {}),
          ...(pinned ? { pinned: true } : {}),
          ...source,
        },
        via,
      );
    },
  }),
  publisher({
    name: "publish_city_archive",
    description:
      "Publish a public arc/item archive record signed by the city key when this session holds a live city cap/grant pass allowing agent/publish-archive.",
    parameters: {
      type: "object",
      required: ["title"],
      properties: {
        title: { type: "string", description: "Archive item title (max 120 chars)." },
        kind: {
          type: "string",
          enum: [...ARCHIVE_TEXT_KINDS, "link"],
          description: "Item kind (defaults to text).",
        },
        text: { type: "string", maxLength: ARCHIVE_TEXT_LIMIT, description: "Body of the text, transcript, or sign-up questions." },
        url: { type: "string", description: "URL for link items." },
        about: { type: "string", description: "Optional summary." },
        desc: { type: "string", description: "Optional short description." },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags." },
        key: { type: "string", description: "Optional record key." },
      },
    },
    type: "arc/item",
    call: "publish-archive",
    build(input, source, via) {
      const title = typeof input.title === "string" ? input.title : "";
      const kind = typeof input.kind === "string" ? input.kind : undefined;
      const text = typeof input.text === "string" ? input.text : undefined;
      const url = typeof input.url === "string" ? input.url : undefined;
      const about = typeof input.about === "string" ? input.about : undefined;
      const desc = typeof input.desc === "string" ? input.desc : undefined;
      const rawTags = asArray(input.tags);
      const tags = rawTags?.filter((item): item is string => typeof item === "string");
      if (
        title.trim().length > 120 ||
        (text?.length ?? 0) > ARCHIVE_TEXT_LIMIT ||
        (url?.trim().length ?? 0) > 2000 ||
        (about?.trim().length ?? 0) > 1000 ||
        (desc?.trim().length ?? 0) > 400 ||
        (tags?.length ?? 0) > 12 ||
        tags?.some((tag) => tag.trim().length > 40)
      ) {
        return { published: false, error: "This item is too long. Review it before publishing." };
      }
      return buildArchivePublishRecord(
        {
          title,
          ...(kind !== undefined ? { kind } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(url !== undefined ? { url } : {}),
          ...(about !== undefined ? { about } : {}),
          ...(desc !== undefined ? { desc } : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...source,
        },
        via,
      );
    },
  }),
];

export const cityPublications: ReadonlyMap<string, (typeof records)[number]> = new Map(records.map((r) => [r.name, r]));

export function publicationTools(opts: BuiltinToolOptions, readNow: (ctx: ToolRunContext) => number): AgentTool[] {
  const inFlightPublishes = new Map<string, Promise<Record<string, unknown>>>();

  const findCurrentBodyMatch = (
    city: string,
    type: PublicationType,
    explicitKey: string | undefined,
    expectedBodyCid: string,
  ): { readonly key: string; readonly cid: string } | undefined => {
    const cityStore = opts.storage?.existing(city);
    if (!cityStore) return undefined;
    if (explicitKey) {
      const held = cityStore.current(type, explicitKey);
      if (held?.header.to === city && held.header.body?.toString() === expectedBodyCid) {
        return { key: explicitKey, cid: held.cid.toString() };
      }
      return undefined;
    }
    for (const rec of cityStore.select({ type, to: city })) {
      const current = cityStore.current(type, rec.header.key);
      if (current?.cid.equals(rec.cid) && rec.header.body?.toString() === expectedBodyCid) {
        return { key: rec.header.key, cid: rec.cid.toString() };
      }
    }
    return undefined;
  };

  const publish = async (ctx: ToolRunContext, type: PublicationType, built: RecordContent, requestedKey?: string) => {
    const signer = opts.citySigner;
    if (!ctx.publication || !opts.storage || !signer) {
      return { published: false, denied: true, error: "A verified publication request is required." };
    }
    const isCoordinator = (actor: string) => (ctx.is ?? opts.is)?.(actor, "coordinator") === true;
    const requester = ctx.payer ?? ctx.asker;
    if (ctx.owner !== ctx.city || !isCoordinator(requester)) {
      return { published: false, denied: true, error: "The requester no longer has permission to publish." };
    }
    if (ctx.publication.kind === "foreground") {
      return { published: false, denied: true, error: "Owner approval is required before publishing." };
    }
    const cleanRequestedKey = requestedKey?.trim() || undefined;
    const targetKey = ctx.publication.targetKey ?? built.key;
    if (ctx.publication.kind === "approved") {
      if (ctx.publication.stale || typeof ctx.publication.approver !== "string" || !isCoordinator(ctx.publication.approver)) {
        return { published: false, denied: true, error: "The task or its approval has changed. Review it again." };
      }
      const currentCid = opts.storage.existing(ctx.city)?.current(type, targetKey)?.cid.toString() ?? null;
      if (ctx.publication.priorCid === undefined || currentCid !== ctx.publication.priorCid) {
        return {
          published: false,
          denied: true,
          error: "The destination record changed while waiting for approval. Review it again.",
        };
      }
    }
    const expectedBodyCid = bodyCid(built.body).toString();
    const opKey = `${ctx.city}:${ctx.jobId}:${type}:${cleanRequestedKey ?? ""}:${expectedBodyCid}`;
    const existingFlight = inFlightPublishes.get(opKey);
    if (existingFlight) return existingFlight;

    const run = (async (): Promise<Record<string, unknown>> => {
      const already = findCurrentBodyMatch(
        ctx.city,
        type,
        ctx.publication?.kind === "approved" ? targetKey : cleanRequestedKey,
        expectedBodyCid,
      );
      if (already) {
        return {
          published: true,
          type,
          key: already.key,
          cid: already.cid,
          ...(ctx.holder && ctx.cap ? { via: { agent: ctx.holder, cap: ctx.cap } } : {}),
        };
      }
      let cid: string | undefined;
      try {
        const writeRecord = () => signer.putRecord(type, targetKey, built.body);
        const written = ctx.withDeliveryCommit ? await ctx.withDeliveryCommit(writeRecord) : await writeRecord();
        if (written.stat !== "ok" && written.stat !== "have") {
          return { published: false, denied: true, error: "The destination rejected the publication." };
        }
        cid = written.cid?.toString();
      } catch {
        cid = undefined;
      }
      if (!cid) {
        cid = findCurrentBodyMatch(ctx.city, type, targetKey, expectedBodyCid)?.cid;
      }
      if (!cid) {
        return { published: false, error: "Publication was not confirmed." };
      }
      return {
        published: true,
        type,
        key: targetKey,
        cid,
        ...(ctx.holder && ctx.cap ? { via: { agent: ctx.holder, cap: ctx.cap } } : {}),
      };
    })();

    inFlightPublishes.set(opKey, run);
    try {
      return await run;
    } finally {
      if (inFlightPublishes.get(opKey) === run) {
        inFlightPublishes.delete(opKey);
      }
    }
  };

  return records.map(({ name, description, parameters, type, call, build }) => ({
    name,
    description,
    parameters: structuredClone(parameters),
    async execute(input, ctx) {
      if (!opts.citySigner) {
        return { published: false, error: "city signer is not configured on this host" };
      }
      const check = verifyLivePassCall(opts.storage, ctx.city, ctx.holder, ctx.cap, "agent", call, readNow(ctx));
      if (!check.active || !ctx.holder || !ctx.cap) {
        return { published: false, denied: true, error: check.reason ?? `city cap/grant pass denied agent/${call}` };
      }
      const origin = source(input, ctx.jobId, ctx.bot);
      const built = build(input, origin, { agent: ctx.holder, cap: ctx.cap });
      return "error" in built ? built : publish(ctx, type, built, origin.key);
    },
  }));
}
