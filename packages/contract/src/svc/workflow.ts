import { type Args, type FieldShape, type FieldValue, service } from "@pol/zu";

export const CITY_REPLAY_AGENT = "replay";
export const CITY_RECAP_AGENT = "recap";
export const CITY_FEED_AGENT = "feed";

const str = { type: "string" } as const;
const int = { type: "integer" } as const;
const bool = { type: "boolean" } as const;
function record<const T extends Record<string, FieldShape>>(fields: T) {
  return { type: "map", fields, req: Object.keys(fields) as (keyof T & string)[] } as const;
}
function list<const T extends FieldShape>(items: T) {
  return { type: "list", items } as const;
}
const method = record({ id: str, name: str, steps: str, checks: str, exception: str, contributor: str, version: int });
const agent = record({ id: str, name: str, duty: str, status: str, revision: int });
const definition = {
  name: str,
  methodId: str,
  agentId: str,
  reviewerId: str,
  coordinator: str,
  backup: str,
  trigger: str,
  time: str,
  timeZone: str,
  days: int,
  budgetMicros: int,
  monthlyMicros: int,
  autoAttach: bool,
  requireReview: bool,
};
const input = record(definition);
const rule = record({
  ...definition,
  id: str,
  revision: int,
  status: str,
  liveVersion: int,
  liveStatus: str,
  grantRequired: bool,
  rollbackGrantRequired: bool,
  liveSummary: str,
  rollbackSummary: str,
  version: int,
  creator: str,
  preview: str,
  nextAt: int,
  spent: int,
  held: int,
  approvedBy: str,
});
const material = record({ id: str, title: str, href: str, version: str, slides: list(str), state: str });
const message = record({ author: str, role: str, text: str, at: int });
const room = record({ id: str, taskId: str, owner: str, bot: str, state: str, messages: list(message), deadline: int });
const charge = record({ agentId: str, job: str, spent: int, held: int, pending: int, tokens: int });
const task = record({
  id: str,
  ruleId: str,
  version: int,
  title: str,
  revision: int,
  status: str,
  stage: str,
  agentId: str,
  owner: str,
  materialId: str,
  summary: str,
  href: str,
  roomId: str,
  createdAt: int,
  updatedAt: int,
  spent: int,
  held: int,
  pending: int,
  charges: list(charge),
  history: list(str),
  canReturn: bool,
  canRetry: bool,
});
const editorial = record({ event: str, title: str, href: str, owner: str, replay: str, assignment: str, updatedAt: int, canOpen: bool });
const limits = { agentId: str, budgetMicros: int, monthlyMicros: int };
const settings = record(limits);
const offer = record({ id: str, name: str, agent: str });
const serviceInfo = record({ id: str, name: str, revision: int, status: str, ...limits, spent: int, held: int });
const receipt = record({ id: str, service: str, status: str, href: str, language: str, updatedAt: int, job: str });
const serviceInput = { service: str, href: str, language: str };
const baseBoard = record({
  city: str,
  me: str,
  primary: str,
  consent: bool,
  coordinators: list(str),
  agents: list(agent),
  methods: list(method),
  rules: list(rule),
  tasks: list(task),
  rooms: list(room),
  materials: list(material),
  editorial: list(editorial),
});
const board = { ...baseBoard, fields: { ...baseBoard.fields, services: list(serviceInfo) } };
const ret = record({ board });
export const description = service({
  $type: "svc",
  v: 1,
  name: "workflow",
  doc: "City services managed by coordinators.",
  calls: {
    directory: { doc: "List active city services.", args: record({}), ret: record({ services: list(offer) }) },
    commission: {
      doc: "Request city work on a public resource.",
      args: record({ requestId: str, ...serviceInput }),
      ret: record({ receipt }),
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    progress: {
      doc: "Read your own city service receipts.",
      args: { type: "map", fields: { id: str, job: str } },
      ret: record({ receipts: list(receipt) }),
    },
    withdraw: { doc: "Stop following your own request.", args: record({ id: str }), ret: record({ receipt }) },
    snapshot: { doc: "Read the current city board.", args: { type: "map", fields: {} }, ret },
    act: {
      doc: "Apply a revision-checked board action as this coordinator.",
      args: {
        type: "map",
        req: ["requestId", "action"],
        fields: {
          requestId: str,
          action: str,
          id: str,
          revision: int,
          name: str,
          duty: str,
          steps: str,
          checks: str,
          exception: str,
          rule: input,
          service: settings,
          materialId: str,
          text: str,
          enabled: bool,
          confirmed: bool,
          coordinator: str,
        },
      },
      ret,
      errs: { conflict: "The requestId was already used with different arguments." },
    },
    receipt: {
      doc: "Read the recorded outcome of a prior requestId.",
      args: record({ requestId: str }),
      ret: {
        type: "map",
        req: ["found"],
        fields: { found: bool, action: str, updatedAt: int, board, receipt },
      },
    },
  },
});
export type BoardService = FieldValue<typeof serviceInfo>;
export type ServiceReceipt = FieldValue<typeof receipt>;
export type ServiceRequest = Args<typeof description, "commission">;
export type BoardEditorial = FieldValue<typeof editorial>;
export type BoardSnapshot = FieldValue<typeof board>;
export type Method = FieldValue<typeof method>;
export type BoardAgent = FieldValue<typeof agent>;
export type BoardRule = FieldValue<typeof rule>;
export type RuleInput = FieldValue<typeof input>;
export type BoardTask = FieldValue<typeof task>;
export type BoardMaterial = FieldValue<typeof material>;
export type WorkRoom = FieldValue<typeof room>;
export type BoardAction = Omit<Args<typeof description, "act">, "requestId">;

export function eventsByReplay(editorial: readonly BoardEditorial[]) {
  const events = new Map<string, string>();
  for (const { href, event } of editorial) {
    if (href.startsWith("/archive/b/") && !href.includes("\\")) events.set(href, events.has(href) ? "" : event);
  }
  return events;
}

export function taskContributors(task: BoardTask) {
  return [...new Set((task.charges ?? []).map((c) => c.agentId))].filter((id) => id !== task.agentId);
}

export function replaySourceQuestion(slides: readonly string[]) {
  const titles = slides
    .map((s) => s.split(" · did:")[0])
    .slice(0, 4)
    .join(" / ");
  const issue =
    slides.length > 1
      ? "Multiple slide decks. Which one belongs to this recording?"
      : "The recording and slide text could not be verified. Which source supports the match?";
  return {
    multiple: slides.length > 1,
    titles,
    summary: [issue, titles, "Approval records a report only. No slides will be changed."].join("\n"),
  };
}

export interface PublicReplay {
  id: string;
  title: string;
  href: string;
  version: string;
  at: number;
  slides: string[];
  state: "missing" | "ready" | "conflict" | "attached" | "locked";
  evidence: string;
}
export interface EditorialReplay {
  event: string;
  title: string;
  href: string;
  replay: "waiting" | "processing" | "quality_hold" | "ready";
  updatedAt: number;
}
export interface ReplayWork {
  editorial?(since: number): EditorialReplay[];
  scan(since: number): Promise<PublicReplay[]>;
  attach(id: string, version: string, allowed: () => boolean): Promise<{ href: string; evidence: string }>;
  manage(owns: (id: string) => boolean): () => void;
}
