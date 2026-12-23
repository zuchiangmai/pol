import { s, sanitizeFeedback } from "@pol/app-kit";
import { SvcFailure } from "@pol/svc-kit";
import type { AgentJobRow } from "./store.ts";

export const articleStyles = s.array(s.oneOf("question", "example", "idea", "headings", "short-paragraphs", "quotes"), 6);
const personalAssistants = s.array(s.object({ id: s.text(80), name: s.text(120), instructions: s.string(4000) }), 3);
export type PersonalAssistant = { readonly id: string; readonly name: string; readonly instructions: string };

export function selectedAssistants(raw: string | undefined, bot: string | undefined): PersonalAssistant[] {
  if (raw === undefined) return [];
  const invalid = () => new SvcFailure("bad", "Choose up to three of your other Bots.");
  if (!bot || typeof raw !== "string" || Buffer.byteLength(raw) > 56000) throw invalid();
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!personalAssistants.is(entries) || !entries.length) throw invalid();
  const used = new Set([bot]);
  return entries.map(({ id, name, instructions }) => {
    if (!id.trim() || !name.trim() || used.has(id) || id.trim() !== id || /\p{Cc}/u.test(id + name)) throw invalid();
    used.add(id);
    return { id, name, instructions };
  });
}

const applicationIds = s.array(s.text(64), 32);

export function selectedApplications(raw: readonly string[] | undefined, bot: string | undefined, plugins: readonly string[] | undefined) {
  if (raw === undefined) return [];
  if (!applicationIds.is(raw) || new Set(raw).size !== raw.length || raw.some((id) => !/^[a-z][a-z0-9-]{0,63}$/.test(id))) {
    throw new SvcFailure("bad", "Choose connected apps.");
  }
  if (raw.length && (!bot || !plugins || raw.some((id) => !plugins.includes(id)))) {
    throw new SvcFailure("deny", "Choose connected apps for your own assistant.");
  }
  return [...raw];
}

export function shortTextsEnabled() {
  return process.env.POL_AGENT_SHORT_TEXTS !== "0";
}

export interface TurnContext {
  readonly replyMode?: string;
  readonly selectedApps?: readonly string[];
  readonly collaborators?: string;
  readonly interactionContext?: string;
  readonly articleStyles?: readonly string[];
  readonly projectContext?: string;
}

const project = s.object({
  id: s.text(24),
  title: s.text(160),
  brief: s.optional(s.string(1200)),
  tasks: s.array({ is: (_): _ is unknown => true }, 4),
});
const progress = s.object({
  job: s.text(240),
  state: s.text(48),
  completedSteps: s.optional(s.int()),
  totalSteps: s.optional(s.int()),
  event: s.optional(s.string(128)),
  draft: s.string(160),
});

export function isRetiredGroupRoundClientId(clientId?: string): boolean {
  return Boolean(clientId?.startsWith("dmr_"));
}

export function projectId(clientId?: string) {
  return /^dmp_([a-f0-9]{24})_[a-f0-9]{64}$/.exec(clientId ?? "")?.[1];
}

export function taskProject(clientId?: string) {
  const id = projectId(clientId) ?? /^personal-[a-f0-9]{64}-[0-9]+-([a-f0-9]{24})$/.exec(clientId ?? "")?.[1];
  return id ? { projectId: id } : {};
}
export function personalChat(job: AgentJobRow, city: string, owner: string, bot: string | undefined) {
  return Boolean(
    bot &&
      owner !== city &&
      job.city === city &&
      job.owner === owner &&
      job.asker === owner &&
      job.bot === bot &&
      !job.holder &&
      !job.cap &&
      job.dispatch?.kind !== "evidence" &&
      !isRetiredGroupRoundClientId(job.clientId) &&
      !taskProject(job.clientId).projectId,
  );
}

export function cardContext(raw: string | undefined, bot: string | undefined, job: string, plugins: readonly string[] | undefined) {
  if (raw === undefined) return;
  const invalid = () => new SvcFailure("bad", "Review the cards in this conversation.");
  if (!bot || typeof raw !== "string" || Buffer.byteLength(raw) > 6000) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (
    !value ||
    typeof value !== "object" ||
    !("bot" in value) ||
    value.bot !== bot ||
    !("job" in value) ||
    value.job !== job ||
    !("entries" in value) ||
    !Array.isArray(value.entries) ||
    !value.entries.length ||
    value.entries.length > 12
  )
    throw invalid();
  const entries = value.entries.map((it: unknown) => {
    const event = sanitizeFeedback(it);
    if (!event || !(event.app === "telegram" || event.app === "report" || plugins?.includes(event.app))) throw invalid();
    return event;
  });
  return JSON.stringify(entries);
}

export function turnContext(
  input: TurnContext | undefined,
  id: string | undefined,
  feedback?: string,
  assistant?: string,
  plugins?: readonly string[],
) {
  if (input?.replyMode !== undefined && input.replyMode !== "messages" && input.replyMode !== "chat")
    throw new SvcFailure("bad", "Choose chat or messages.");
  const styles = input?.articleStyles;
  if (styles && !articleStyles.is(styles)) throw new SvcFailure("bad", "Choose a supported writing style.");
  const raw = input?.projectContext;
  const bots = selectedAssistants(input?.collaborators, assistant);
  const apps = selectedApplications(input?.selectedApps, assistant, plugins);
  const choices: TurnContext = {
    ...(apps.length ? { selectedApps: apps } : {}),
    ...(bots.length ? { collaborators: JSON.stringify(bots) } : {}),
    ...(styles?.length ? { articleStyles: [...new Set(styles)] } : {}),
    ...(feedback ? { interactionContext: feedback } : {}),
  };
  if (raw === undefined) return choices;
  const invalid = () => new SvcFailure("bad", "Refresh the selected project.");
  if (!id || Buffer.byteLength(raw) > 4096) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!project.is(value) || value.id !== id) throw invalid();
  const tasks = value.tasks.map((item) => {
    if (item === "unknown") return item;
    if (!progress.is(item)) throw invalid();
    const { job, state, completedSteps, totalSteps, event, draft } = item;
    return { job, state, completedSteps, totalSteps, event, draft };
  });
  const { title, brief } = value;
  return { ...choices, projectContext: JSON.stringify({ title, brief, tasks }) };
}
