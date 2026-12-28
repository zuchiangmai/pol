import type { AgentJobState } from "@pol/contract/svc/demos";
import type { DemosServer, DemosThreadState } from "@pol/srv-demos";
import type { AiBudget } from "@pol/svc-kit";
import type { WorkLimits } from "./bot-lists.ts";

export interface CityWorkInput {
  readonly requestId: string;
  readonly agentId: string;
  readonly prompt: string;
  readonly budgetMicros?: number;
  readonly groupMessage?: boolean;
  readonly practice?: "record" | "report";
  readonly replyTo?: { readonly coordinator: string; readonly bot: string; readonly revision?: string };
  readonly authorized?: () => boolean;
}

export interface CityWorkReceipt {
  readonly requestId: string;
  readonly agentId: string;
  readonly job: string;
  readonly task: string;
  readonly city: string;
  readonly owner: string;
  readonly payer: string;
  readonly bot?: string;
  readonly state: AgentJobState;
  readonly text: string;
  readonly error?: string;
  readonly spent: number;
  readonly held: number;
  readonly pending: number;
  readonly unresolved: number;
  readonly attempts: number;
  readonly tokens: number;
}

export interface CityPracticeReviewInput {
  readonly requestId: string;
  readonly agentId: string;
  readonly sourceIds: readonly string[];
  readonly budgetMicros: number;
  readonly authorized: () => boolean;
}

export interface CityWorkService {
  persist(): Promise<void>;
  primary(coordinator: string): string | undefined;
  primaryBinding(coordinator: string): { readonly bot: string; readonly revision: string } | undefined;
  submit(input: CityWorkInput): CityWorkReceipt;
  get(requestId: string): CityWorkReceipt | undefined;
  stop(requestId: string): CityWorkReceipt | undefined;
  reviewPractice?(input: CityPracticeReviewInput): CityWorkReceipt | undefined;
  acceptPractice?(requestId: string): void;
}

type Submission = Promise<void> | "failed";

function toAgentJobState(state: DemosThreadState, submission: Submission | undefined): AgentJobState {
  if (state === "waiting_input") return "waiting_approval";
  if (state === "failed" || state === "stopped") return state;
  if (submission === "failed") return "failed";
  return state === "running" || submission !== undefined ? "running" : "done";
}

const conversationOf = (requestId: string): string => `work_${requestId}`;

export function cityWork(opts: {
  readonly city: string;
  readonly demos: DemosServer;
  readonly ledger: AiBudget | undefined;
  readonly checkAllowance: () => void;
  readonly limits: WorkLimits;
}): CityWorkService {
  const { city, demos, ledger, checkAllowance, limits } = opts;
  const { collab } = demos.engine;
  const submissions = new Map<string, Submission>();
  const get = (requestId: string): CityWorkReceipt | undefined => {
    const threadId = conversationOf(requestId);
    const thread = collab.getThread(threadId);
    if (!thread) return undefined;
    const meta = limits.getMeta?.(threadId);
    const answer = collab.listMessages(thread.threadId).messages.findLast((message) => message.role === "bot");
    const cost = ledger?.reports().taskTotal(city, thread.threadId);
    return {
      requestId,
      agentId: meta?.agentId ?? thread.botId,
      job: thread.threadId,
      task: requestId,
      city,
      owner: city,
      payer: city,
      ...(meta?.bot !== undefined ? { bot: meta.bot } : {}),
      state: toAgentJobState(thread.state, submissions.get(threadId)),
      text: answer?.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n") ?? "",
      spent: cost?.spent ?? 0,
      held: cost?.held ?? 0,
      pending: cost?.pending ?? 0,
      unresolved: cost?.unresolved ?? 0,
      attempts: cost?.attempts ?? 0,
      tokens: thread.tokens,
    };
  };
  return {
    async persist() {
      await Promise.all<Submission>(submissions.values());
    },
    primary: () => "demos",
    primaryBinding: () => ({ bot: "demos", revision: "1" }),
    submit: ({ requestId, agentId, prompt, budgetMicros, replyTo }) => {
      const existing = get(requestId);
      if (existing) return existing;
      checkAllowance();
      const threadId = conversationOf(requestId);
      const targetBot = replyTo?.bot ?? agentId;
      collab.createThread({ threadId, ownerId: city, botId: targetBot, title: prompt.slice(0, 64) });
      if (budgetMicros !== undefined) limits.set(threadId, budgetMicros);
      limits.setMeta?.(threadId, { agentId, ...(replyTo ? { bot: replyTo.bot } : {}) });
      const submission = demos.threads
        .send({ ownerId: city, askerId: city, botId: targetBot, threadId, text: prompt, requestId })
        .catch(async (error: unknown) => {
          console.error("City work submission failed.", error);
          await collab.runSerializedWrite(() => {
            const state = collab.getThread(threadId)?.state;
            if (state === "idle" || state === "running") collab.updateThreadMeta(threadId, { state: "failed" });
          });
        })
        .then(
          () => {
            submissions.delete(threadId);
          },
          (error: unknown) => {
            submissions.set(threadId, "failed");
            console.error("Could not save the city work failure.", error);
          },
        );
      submissions.set(threadId, submission);
      const receipt = get(requestId);
      if (!receipt) throw new Error("The work was not kept.");
      return receipt;
    },
    get,
    stop: (requestId) => {
      const receipt = get(requestId);
      if (!receipt) return undefined;
      demos.threads.stop({ threadId: receipt.job }).catch((error: unknown) => console.error("Could not stop city work.", error));
      return { ...receipt, state: "stopped" };
    },
  };
}
