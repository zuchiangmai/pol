import type { WorkflowScheduleConfig } from './src/client/lib/workflow-types.ts'

export type Stage =
  | { id: string; title: string; kind: 'agent'; prompt: string }
  | { id: string; title: string; kind: 'review'; returnStageId: string }
export type TaskState = 'queued' | 'running' | 'completed' | 'waiting_review' | 'needs_attention' | 'terminating' | 'terminated'
export type Outcome = 'unknown' | 'succeeded' | 'failed' | 'cancelled'
export type Actor = { kind: 'user' | 'system'; id: string }
export type Change = { requestId: string; taskId: string; expectedRevision: number }
export type Review = Change & {
  reviewId: string
  subjectHash: string
  decision: 'approved' | 'returned' | 'terminated'
  feedback?: string
}
export type Attempt = {
  id: string
  taskId: string
  visitId: string
  prompt: string
  promptHash: string
  ownerToken: string
  state: 'prepared' | 'running' | Outcome
  error: { code?: string; message?: string } | null
}
export type Artifact = {
  snapshotRef: string
  contentHash: string
  byteLength: number
  label: string
  mediaType: string
}
export type Task = {
  id: string
  workspaceId: string
  title: string
  input: { text: string }
  workflowId: string
  workflowVersionId: string
  executionConfig: Record<string, unknown>
  state: TaskState
  revision: number
  currentStage: Stage
  currentVisitId: string
  review: { id: string; subjectHash: string } | null
  feedback: string[]
  canRetry: boolean
  createdAt: number
  updatedAt: number
  attempts: Attempt[]
  effectiveArtifacts: (Artifact & { attemptId: string })[]
  artifacts: (Artifact & { attemptId: string })[]
}
export interface Store {
  createWorkflow(payload: {
    requestId: string
    name: string
    workspaceId: string
    rootPath: string
    executionScope: string
    definition: { stages: readonly Stage[] }
  }, actor: Actor): { id: string; versionId: string }
  createTask(payload: {
    requestId: string
    workflowId: string
    expectedVersionId: string
    title: string
    input: { text: string }
    executionConfig: Record<string, unknown>
  }, actor: Actor): Task
  getTask(id: string): Task
  listTasks(workspaceId: string): Task[]
  prepareAttempt(payload: {
    taskId: string
    expectedRevision: number
    prompt: string
    executorSnapshot: { policy: string; city: string }
    ownerInstanceId: string
  }): Attempt
  finishAttempt(payload: {
    attemptId: string
    ownerToken: string
    outcome: string
    artifact?: Artifact
    evidence: Record<string, unknown>
    error?: { message: string }
  }): Task
  recoverInterrupted(ownerInstanceId: string): Task[]
  terminateTask(payload: Change, actor: Actor): Task
  retryTask(payload: Change, actor: Actor): Task
  decideReview(payload: Review, actor: Actor): Task
  close(): void
}
export function nextScheduleTime(config: WorkflowScheduleConfig, after: number): number | null
export function openWorkflowStore(path: string, workspaceId?: string): Store
