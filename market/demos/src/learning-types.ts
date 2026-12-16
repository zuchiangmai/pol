import type { WritingRule } from "@pol/app-kit";

export type { WritingRule } from "@pol/app-kit";

export interface StudyProject {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly jobs: readonly string[];
}

interface LearningSource {
  readonly job: string;
  readonly title: string;
  readonly linked: boolean;
  readonly included: boolean;
  readonly example: boolean;
  readonly available: boolean;
}

export interface LearnedStyle {
  readonly id: string;
  readonly rule: WritingRule;
  readonly titles: readonly string[];
  readonly example: boolean;
}

export interface LearningView {
  readonly bot: string;
  readonly revision: string;
  readonly projects: readonly StudyProject[];
  readonly current?: string;
  readonly enabled: boolean;
  readonly unsent?: boolean;
  readonly sources: readonly LearningSource[];
  readonly learned: readonly LearnedStyle[];
  readonly rules: readonly WritingRule[];
  readonly disabled: readonly WritingRule[];
  readonly undo: boolean;
}

export type LearningChange =
  | { type: "create"; title: string; brief: string }
  | { type: "edit"; id: string; title: string; brief: string }
  | { type: "remove"; id: string }
  | { type: "select"; id?: string }
  | { type: "review"; enabled: boolean }
  | { type: "link" | "unlink"; job: string }
  | { type: "include" | "exclude" | "example"; job: string; draft?: { id: string; title?: string } }
  | { type: "disable" | "restore" | "enable"; rule: WritingRule }
  | { type: "undo" | "refresh" };

export type LearningAction = LearningChange & { readonly bot: string; readonly revision: string };
