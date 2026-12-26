import { contentText } from "@earendil-works/pi-ai";
import {
  type ConversationId,
  configure,
  defineDoc,
  defineExtension,
  defineTask,
  defineTool,
  type EntryId,
  type EntryRecord,
  type Extension,
  LiveDoc,
  SubmissionSettled,
  type TaskId,
  type Tx,
} from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { formatSenderHeader } from "./senders.ts";

type Subagent = {
  conversationId: ConversationId;
  reported: EntryId[];
};

const SubagentsDoc = defineDoc<{ agents: Record<string, Subagent>; reporters: Record<string, TaskId> }>({
  kind: "demos.subagent-registry",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ agents: {}, reporters: {} }),
  checkpointWhen: (_value: unknown, _ops: unknown, info: { readonly deltasSinceBase: number }) => info.deltasSinceBase >= 16,
});

const Anchor = defineTask<null, { phase: "done" }, null>({
  name: "demos.subagent-anchor",
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: (_anchor, runtime, ctx) =>
      runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }) as const, ctx),
  },
  abort: (_anchor, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }) as const, ctx),
});

type ReporterInput = { name: string; conversationId: ConversationId; task: string };
type ReporterState = { phase: "deliver" } | { phase: "report"; report?: string };

const Reporter = defineTask<ReporterInput, ReporterState, null>({
  name: "demos.subagent-reporter",
  version: 1,
  initial: () => ({ phase: "deliver" }),
  phases: {
    deliver: async (reporter, runtime, ctx) => {
      const { name, conversationId, task } = reporter.input;
      const child = await runtime.conversation(conversationId, ctx);
      if (!child) throw new Error(`Subagent conversation ${conversationId} is missing.`);
      const submission = await child.submit({ type: "input", content: task, whenBusy: "steer", requestId: `subagent:${reporter.id}` }, ctx);
      const settled = await submission.wait(ctx);
      await runtime.commit(async (tx) => {
        const next = (report?: string) =>
          ({ status: "running", checkpoint: { phase: "report", ...(report !== undefined ? { report } : {}) } }) as const;
        if (settled.status === "unanswered") {
          return next(settled.reason === "aborted" ? undefined : `Subagent ${name} ended without an answer: ${settled.reason}`);
        }
        if (settled.type !== "input") return next();
        const agent = (await tx.doc(SubagentsDoc, runtime.conversationId)).agents[name];
        if (!agent || agent.reported.includes(settled.answer)) return next();
        agent.reported.push(settled.answer);
        return next(`Subagent ${name} answered (no reply needed):\n${await answerText(tx, settled.answer)}`);
      }, ctx);
    },
    report: async (reporter, runtime, ctx) => {
      const { report } = reporter.state.checkpoint;
      if (report !== undefined) {
        const main = await runtime.conversation(runtime.conversationId, ctx);
        const { name } = reporter.input;
        await main?.submit(
          {
            type: "input",
            content: `${formatSenderHeader({ kind: "subagent", id: name, name })}\n${report}`,
            whenBusy: "followUp",
            requestId: `subagent-report:${reporter.id}`,
          },
          ctx,
        );
      }
      await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }) as const, ctx);
    },
  },
  abort: (_reporter, runtime, ctx) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }) as const, ctx),
});

function textOf(entry: EntryRecord | undefined): string {
  const message = entry?.model?.[0];
  return message?.role === "assistant" ? contentText(message.content.filter((part) => part.type === "text")).trim() : "";
}

async function answerText(tx: Tx, answer: EntryId): Promise<string> {
  return textOf(await tx.entry(answer)) || "(no text)";
}

const ANSWERED = "answered";

/**
 * The `subagent` tool. A subagent is a conversation of its own that outlives the call that made it. `onChild` is told
 * of its conversation before the subagent can run.
 */
export function createSubagentsExtension(onChild: (parentConversationId: number, childConversationId: number) => void): Extension {
  const subagent = defineTool({
    name: "subagent",
    description:
      "Delegate parallel or background work to a named subagent that shares this Bot's workspace and remembers its earlier tasks. " +
      "action: run (name, task) starts the subagent or gives it more work; steer (name, task) corrects it while it works; stop (name); list. " +
      "run and steer wait for the answer. With wait: false they return at once and the answer arrives later as a message.",
    parameters: obj({
      action: str(),
      name: opt(str()),
      task: opt(str()),
      wait: opt(bool()),
    }),
    replay: "safe",
    async execute(args, api, ctx) {
      const say = (text: string, isError = false) => ({ output: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });
      const registry = (await api.snapshot(SubagentsDoc, api.conversationId, ctx)) ?? { agents: {}, reporters: {} };

      if (args.action === "list") {
        const statuses: Record<string, unknown> = {};
        for (const [each, agent] of Object.entries(registry.agents)) {
          const live = await api.snapshot(LiveDoc, agent.conversationId, ctx);
          statuses[each] = { conversationId: agent.conversationId, running: live?.run !== undefined };
        }
        return say(JSON.stringify(statuses, null, 2));
      }

      const name = args.name?.trim() || "worker";
      const known = Object.hasOwn(registry.agents, name) ? registry.agents[name] : undefined;
      if (args.action === "stop") {
        if (!known) return say(`No subagent named ${name}.`, true);
        if (!(await api.memo<boolean>("stopped", ctx))) {
          await (await api.conversation(known.conversationId, ctx))?.abort(ctx);
          await api.memo("stopped", true, ctx);
        }
        return say(`Stopped subagent ${name}.`);
      }

      const answered = await api.readSignal(SubmissionSettled, ANSWERED, ctx);
      if (answered?.kind === "value") {
        const settled = answered.value;
        if (settled.status !== "done" || settled.type !== "input") {
          const reason = settled.status === "unanswered" ? settled.reason : settled.status;
          return say(reason === "aborted" ? `Subagent ${name} was stopped.` : `Subagent ${name} ended without an answer: ${reason}`, true);
        }
        const { answer } = settled;
        return say(await api.commit((tx) => answerText(tx, answer), ctx));
      }

      const task = args.task?.trim();
      if (!task) return say("task is required.", true);

      const { instructions } = await api.agent(ctx);
      const conversationId = await api.commit(async (tx) => {
        const doc = await tx.doc(SubagentsDoc, api.conversationId);
        const background = { ownership: { kind: "conversation" }, background: true } as const;
        if (!Object.hasOwn(doc.agents, name)) {
          const anchor = await tx.createTask(Anchor, null, background);
          const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
          await configure(tx, child.id, {
            extensions: { remove: [extension] },
            instructions: `${instructions ?? ""}\n\nYou are the subagent "${name}". Do the task you are given and answer the agent that gave it. Your answer is all it sees.`,
          });
          onChild(Number(api.conversationId), Number(child.id));
          doc.agents[name] = { conversationId: child.id, reported: [] };
        }
        const agent = doc.agents[name];
        if (!agent) throw new Error(`Subagent ${name} was not created.`);
        if (args.wait === false && doc.reporters[api.taskId] === undefined) {
          doc.reporters[api.taskId] = await tx.createTask(Reporter, { name, conversationId: agent.conversationId, task }, background);
        }
        return agent.conversationId;
      }, ctx);

      if (args.wait === false) return say(JSON.stringify({ status: "running", name, conversationId }));
      const child = await api.conversation(conversationId, ctx);
      if (!child) return say(`Subagent ${name} is no longer there.`, true);
      await child.submit(
        {
          type: "input",
          content: task,
          whenBusy: "steer",
          requestId: `subagent:${api.taskId}`,
          notify: { taskId: api.taskId, key: ANSWERED },
        },
        ctx,
      );
      return { kind: "sleep", signals: [SubmissionSettled.key(ANSWERED)] };
    },
  });

  const extension: Extension = defineExtension({
    name: "demos.subagents",
    tasks: [Anchor, Reporter],
    tools: [subagent],
  });
  return extension;
}
