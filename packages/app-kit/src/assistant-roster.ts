import { type Infer, s } from "./schema.ts";

const bot = s.object({
  id: s.text(64),
  name: s.text(120),
  icon: s.text(48),
  prompt: s.string(4000),
  preferredApps: s.optional(s.array(s.text(64), 32)),
  removed: s.boolean(),
  updatedAt: s.int(),
});
const roster = s.object({ bots: s.array(bot, 512), main: s.string(64), groups: s.record(s.text(48)) });

export type AssistantRoster = Infer<typeof roster>;
const validId = (id: string) => /^[a-z0-9_-]{1,64}$/i.test(id);
const sensitive =
  /(?:password|secret|authorization|api[ _-]?key|private[ _-]?key|access[ _-]?token|密码|密钥|私钥|口令|助记词)\s*[:=：]|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:bearer\s+|sk-|ghp_|github_pat_)[a-z\d_.-]{8,}/iu;

export function sensitiveAssistantText(text: string) {
  return sensitive.test(text);
}

export function shareableAssistant(entry: AssistantRoster["bots"][number]) {
  if (!bot.is(entry) || !validId(entry.id)) return false;
  const apps = entry.preferredApps ?? [];
  return (
    new Set(apps).size === apps.length &&
    apps.every(validId) &&
    ![entry.id, entry.name, entry.icon, entry.prompt, ...apps].some(sensitiveAssistantText)
  );
}

export function parseAssistantRoster(text: string): AssistantRoster | undefined {
  if (typeof text !== "string" || text.length > 1_048_576) return;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return;
  }
  if (!roster.is(value) || Object.keys(value).length !== 3 || (value.main && !validId(value.main))) return;
  const names = Object.entries(value.groups);
  if (names.length > 512 || names.some(([id, name]) => !validId(id) || sensitiveAssistantText(name))) return;
  if (value.bots.some((entry) => Object.keys(entry).length !== (entry.preferredApps ? 7 : 6) || !shareableAssistant(entry))) return;
  if (new Set(value.bots.map((entry) => entry.id)).size !== value.bots.length) return;
  return value;
}

export const groupPeerAnswer = s.object({
  bot: s.text(128),
  name: s.text(120),
  index: s.int(),
  status: s.oneOf("completed"),
  result: s.text(24000),
  next: s.optional(s.text(128)),
  limit: s.optional(s.boolean()),
});
