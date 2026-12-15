export const WRITING_RULES = ["question", "example", "idea", "headings", "short-paragraphs", "quotes"] as const;
export type WritingRule = (typeof WRITING_RULES)[number];

export interface StudyProject {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly jobs: readonly string[];
}

export interface LearningSource {
  readonly job: string;
  readonly title: string;
  readonly linked: boolean;
  readonly included: boolean;
  readonly example: boolean;
  readonly available: boolean;
}

export interface WritingSuggestion {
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
  readonly sources: readonly LearningSource[];
  readonly suggestions: readonly WritingSuggestion[];
  readonly rules: readonly WritingRule[];
  readonly trial?: WritingRule;
  readonly undo: boolean;
}

export type LearningChange =
  | { type: "create"; title: string; brief: string }
  | { type: "edit"; id: string; title: string; brief: string }
  | { type: "remove"; id: string }
  | { type: "select"; id?: string }
  | { type: "review"; enabled: boolean }
  | { type: "link" | "unlink" | "include" | "exclude" | "example"; job: string }
  | { type: "try" | "accept" | "dismiss"; id: string }
  | { type: "disable"; rule: WritingRule }
  | { type: "undo" | "cancel-trial" | "refresh" };

export type LearningAction = LearningChange & { readonly bot: string; readonly revision: string };
