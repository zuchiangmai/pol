import { type ActionOutcome, type Infer, newRequestId, type ReliableOutbox, type Schema, type SharedServiceClient, s } from "@pol/app-kit";
import { CITY_NOTE_LIMITS } from "@pol/contract/svc/demos";
import { coordinatorForbiddenOutcome, type DemosCtx, isPreWireOfflineError } from "./bus.ts";
import type { DemosSnapshot } from "./model.ts";
import { type DemosOutboxMeta, writeConflict } from "./outbox-sync.ts";

export const workPageFields = {
  cursor: s.optional(s.doc(s.string(24), "Next cursor returned by the previous page")),
  limit: s.optional(s.doc(s.int(), "Maximum number of entries per list. Omit for the full view.")),
};

const scope = {
  cityId: s.doc(s.text(256), "Current city DID"),
  owner: s.doc(s.text(256), "Current personal account DID"),
};
export const inboxScope = s.object({ ...scope, ...workPageFields });
export const mailIntent = s.object({
  ...scope,
  action: s.doc(s.oneOf("send", "approve", "accept", "withdraw", "decline", "reply"), "Confirm a specific invitation, review or reply"),
  confirmed: s.doc(s.boolean(), "Confirm this action and any stated costs or shared content"),
  id: s.optional(s.doc(s.text(128), "Existing invitation ID")),
  requestId: s.optional(s.doc(s.text(128), "Stable identifier for a new request, reused on retry")),
  to: s.optional(s.doc(s.text(256), "Recipient DID")),
  kind: s.optional(s.doc(s.oneOf("notice", "ask", "handoff"), "Send a notice, ask a question, or offer a task")),
  text: s.optional(s.doc(s.text(16000), "Only the text approved for sharing")),
  bot: s.optional(s.doc(s.text(128), "Your own assistant to do the work")),
});
export const message = s.object({
  id: s.text(128),
  from: s.text(256),
  to: s.text(256),
  kind: s.text(32),
  text: s.string(),
  state: s.text(32),
  job: s.string(),
  bot: s.string(),
  answer: s.string(),
  reply: s.string(),
  createdAt: s.int(),
  updatedAt: s.int(),
});
export const mailbox = s.object({ nextCursor: s.optional(s.string()), items: s.array(message), requestId: s.text(128) });
const target = {
  ...scope,
  bot: s.doc(s.text(128), "Assistant ID from the relevant roster"),
  cityBot: s.doc(s.boolean(), "Use a city-owned assistant instead of a personal assistant"),
};
export const skillTarget = s.object({ ...target, ...workPageFields });
export const notesTarget = s.object({ ...scope, bot: target.bot, ...workPageFields });
export const editCityNote = s.object({
  ...scope,
  bot: target.bot,
  confirmed: s.doc(s.boolean(), "Confirm changes to this city assistant"),
  action: s.doc(s.oneOf("save", "delete"), "Write a public reference note or remove it"),
  id: s.optional(s.doc(s.text(128), "Existing note identifier")),
  expectedUpdatedAt: s.optional(s.doc(s.int(), "Update time of the reviewed note")),
  topic: s.optional(s.doc(s.text(CITY_NOTE_LIMITS.topic), "Short title")),
  text: s.optional(s.doc(s.text(CITY_NOTE_LIMITS.text), "Public reference for this assistant only")),
});
const note = s.object({ id: s.string(), topic: s.string(), text: s.string(), updatedAt: s.int() });
export const notes = s.object({ nextCursor: s.optional(s.string()), memories: s.array(note) });
export const changedNote = s.object({ id: s.string() });
export type CityNote = Infer<typeof note>;
export const changeSkill = s.object({
  ...target,
  slug: s.doc(s.string(64), "Stable skill slug, empty for new skills"),
  revision: s.doc(s.string(128), "Version read before writing, empty for new skills"),
  action: s.doc(s.oneOf("save", "restore", "delete"), "Save and protect an edit, restore a version, or remove a skill"),
  confirmed: s.doc(s.boolean(), "Confirm this change for the selected assistant"),
  name: s.optional(s.doc(s.text(80), "Short skill name")),
  summary: s.optional(s.doc(s.text(240), "When to apply the skill")),
  steps: s.optional(s.doc(s.array(s.text(512), 8), "Ordered instructions without private content")),
});
export const skillCatalog = s.object({
  nextCursor: s.optional(s.string()),
  skills: s.array(
    s.object({
      slug: s.text(64),
      name: s.text(80),
      summary: s.string(240),
      steps: s.array(s.string(512), 8),
      revision: s.string(128),
      learned: s.boolean(),
      canRestore: s.boolean(),
    }),
  ),
});
export type MailItem = Infer<typeof message>;
export type BotMethod = Infer<typeof skillCatalog>["skills"][number];

type Service = NonNullable<DemosCtx["svc.demos"]>;
export function createTeam(
  ctx: Pick<DemosCtx, "svc.demos" | "random">,
  agentClient: SharedServiceClient<"svc.demos">,
  outbox: ReliableOutbox<DemosOutboxMeta>,
  snapshot: () => DemosSnapshot,
  ready: () => Promise<void>,
  session: () => number,
) {
  async function call<T>(
    input: Infer<typeof inboxScope>,
    schema: Schema<T>,
    read: (api: Service) => Promise<unknown>,
    write = false,
  ): Promise<ActionOutcome<T>> {
    const start = session();
    const current = () => {
      const snap = snapshot();
      return (
        start >= 0 &&
        start === session() &&
        snap.ready &&
        snap.me === input.owner &&
        snap.city === input.cityId &&
        snap.canManageCity &&
        !snap.cityClosed
      );
    };
    if (!current()) return coordinatorForbiddenOutcome();
    await ready();
    if (!current()) return coordinatorForbiddenOutcome();
    const status = agentClient.status();
    const api = ctx["svc.demos"];
    if (!api || status.readiness === "offline") {
      return { ok: false, error: { code: "offline", retryable: true, messageKey: "Couldn’t reach the assistant. Try again." } };
    }
    try {
      const result = await read(api);
      if (!current()) return coordinatorForbiddenOutcome();
      if (schema.is(result)) return { ok: true, data: result };
    } catch (err) {
      if (isPreWireOfflineError(err)) {
        return { ok: false, error: { code: "offline", retryable: true, messageKey: "Couldn’t reach the assistant. Try again." } };
      }
      if (write) return writeConflict();
    }
    return { ok: false, error: { code: "offline", retryable: true, messageKey: "Couldn’t reach the assistant. Try again." } };
  }
  void outbox;
  return {
    mail(input: Infer<typeof inboxScope>) {
      return call(input, mailbox, async () => ({ items: [], requestId: newRequestId(ctx.random) }));
    },
    act(input: Infer<typeof mailIntent>): Promise<ActionOutcome<MailItem>> {
      if (!input.confirmed || !mailIntent.is(input)) return Promise.resolve(coordinatorForbiddenOutcome());
      return Promise.resolve({
        ok: false,
        error: { code: "unavailable", retryable: false, messageKey: "Assistant mail is unavailable in this version." },
      });
    },
    notes(input: Infer<typeof notesTarget>) {
      return call(input, notes, async (api) => {
        const { memories } = await api.call("memory-list", { bot: input.bot, owner: input.cityId, notesOnly: true });
        return { memories: memories.map(({ id, topic, text, updatedAt }) => ({ id, topic, text, updatedAt: Number(updatedAt) })) };
      });
    },
    editNote(input: Infer<typeof editCityNote>) {
      if (!input.confirmed || !editCityNote.is(input)) return Promise.resolve(coordinatorForbiddenOutcome());
      const { bot, id, topic, text, action, expectedUpdatedAt } = input;
      if ((id && expectedUpdatedAt === undefined) || (action === "delete" ? !id : !text?.trim())) return Promise.resolve(writeConflict());
      return call(
        input,
        changedNote,
        async (api) => {
          if (action === "delete" && id && expectedUpdatedAt !== undefined) {
            const result = await api.call("memory-remove", { owner: input.cityId, bot, id, expectedUpdatedAt });
            if (!result.removed) throw Error();
            return { id };
          }
          const { memory } = await api.call("memory-save", {
            owner: input.cityId,
            bot,
            ...(id && expectedUpdatedAt !== undefined ? { id, expectedUpdatedAt } : {}),
            ...(topic ? { topic } : {}),
            text: text ?? "",
          });
          return { id: memory.id };
        },
        true,
      );
    },
    list(input: Infer<typeof skillTarget>) {
      return call(input, skillCatalog, (api) =>
        api.call("skills-list", { owner: input.cityBot ? input.cityId : input.owner, bot: input.bot }),
      );
    },
    change(input: Infer<typeof changeSkill>) {
      if (!input.confirmed || !changeSkill.is(input)) return Promise.resolve(coordinatorForbiddenOutcome());
      const { bot, cityBot, slug, revision, action, name, summary, steps } = input;
      const owner = cityBot ? input.cityId : input.owner;
      return call(
        input,
        skillCatalog,
        (api) =>
          action === "delete"
            ? api.call("skills-remove", { bot, owner, slug, revision })
            : api.call("skills-save", {
                bot,
                owner,
                slug,
                revision,
                ...(action === "restore" ? { restore: true } : {}),
                ...(name ? { name } : {}),
                ...(summary ? { summary } : {}),
                ...(steps ? { steps: [...steps] } : {}),
              }),
        true,
      );
    },
  };
}
