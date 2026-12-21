import { posix } from "node:path";
import { SvcFailure } from "@pol/svc-kit";
import { teamBotWorkspaceDirectory } from "rakazo-computer";
import type { HostAttachmentStore } from "./deck-audio.ts";
import { groupTurn } from "./group-round.ts";
import { WORKSPACE_ROOT } from "./pi-env.ts";
import { inputTransfer, prepareRecapDeck, recapTransferTimeout, recapWorkspace } from "./recap-deck.ts";
import { personalArticle } from "./recap-tracks.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";
import { type AgentJobRow, type AgentStore, teamComputerKey } from "./store.ts";
import { privateReader, type ToolRunContext } from "./tools.ts";
import { taskProject } from "./turn-context.ts";
export function workspaceFor(store: AgentStore, city: string, job: AgentJobRow) {
  const trigger = store.recapTrigger(job.id);
  const editorial = !!trigger && !!personalArticle(trigger) && !JSON.parse(trigger).cityEditorial;
  const personal = job.city === city && privateReader(job) && (!trigger || editorial);
  if (!personal) {
    return {
      computerKey: job.id,
      sessionId: job.id,
      isTeam: false,
      defaultCwd: WORKSPACE_ROOT,
      botId: undefined,
      workspaceSubdir: undefined,
      isolatedRoot: undefined,
      toolPaths: {},
      teamScope: undefined,
    } as const;
  }
  const bot = job.bot?.trim().toLowerCase();
  const separate = editorial || !bot || groupTurn(job.clientId) || Boolean(taskProject(job.clientId).projectId);
  const botId = separate ? `.task-${job.id}` : bot;
  if (!separate && (!/^[a-z0-9_-][a-z0-9._-]*$/.test(botId) || botId.includes("..")))
    throw new SvcFailure("bad", "Invalid assistant workspace.");
  const computerKey = teamComputerKey(city, job.owner);
  const workspaceSubdir = teamBotWorkspaceDirectory(botId);
  return {
    computerKey,
    sessionId: computerKey,
    isTeam: true,
    botId,
    workspaceSubdir,
    isolatedRoot: editorial ? workspaceSubdir : undefined,
    toolPaths: editorial ? { recapDirectory: workspaceSubdir } : {},
    defaultCwd: editorial ? WORKSPACE_ROOT : posix.join(WORKSPACE_ROOT, workspaceSubdir),
    teamScope: editorial ? undefined : { scope: "team" as const, botId, confined: groupTurn(job.clientId) },
  } as const;
}

export type PreparedInputs = Pick<ToolRunContext, "recapDeck">;
type Workspace = ReturnType<typeof workspaceFor>;
export function workspaceInputs(store: AgentStore, jobId: string) {
  const source = store.recap(jobId);
  const offline = !!source?.presentationFile;
  function backend(sandbox: SandboxBackend, comp: Workspace) {
    return comp.isolatedRoot ? recapWorkspace(sandbox, comp.sessionId, comp.isolatedRoot) : sandbox;
  }
  return {
    needsSetup: !!(source?.audio || offline),
    network: (comp: Workspace) => (offline && !comp.isolatedRoot ? (false as const) : undefined),
    env(sandbox: SandboxBackend, comp: Workspace) {
      return { sandbox: backend(sandbox, comp), ...(offline ? { allowNet: () => false } : {}) };
    },
    stage: (files: readonly SandboxStagedFile[], timeoutMs: number) => inputTransfer(files, timeoutMs, !!source),
    timeout: (bytes: number, timeoutMs: number) => (offline ? recapTransferTimeout(bytes, timeoutMs) : timeoutMs),
    async prepare(
      job: AgentJobRow,
      comp: Workspace,
      sandbox: SandboxBackend,
      attachments: HostAttachmentStore,
      signal: AbortSignal,
      timeoutMs: number,
      invoke: (name: string, key: string, args: Record<string, unknown>) => Promise<unknown>,
    ): Promise<PreparedInputs> {
      if (source?.audio) await invoke("transcribe_audio", "prepare-recording", { cid: source.audio, mime: source.parts?.[0]?.mime });
      if (!source?.presentationFile) return {};
      const recapDeck = await prepareRecapDeck(
        backend(sandbox, comp),
        job.id,
        attachments,
        signal,
        timeoutMs,
        job.uses?.includes("vision"),
      );
      return { recapDeck };
    },
  };
}
