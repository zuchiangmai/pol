export interface StudyProject {
  readonly id: string;
  readonly title: string;
  readonly brief: string;
  readonly jobs: readonly string[];
}

export interface LearningView {
  readonly bot: string;
  readonly revision: string;
  readonly projects: readonly StudyProject[];
  readonly current?: string;
}

export type LearningChange =
  | { type: "create"; title: string; brief: string }
  | { type: "edit"; id: string; title: string; brief: string }
  | { type: "remove"; id: string }
  | { type: "select"; id?: string }
  | { type: "link" | "unlink"; job: string };

export type LearningAction = LearningChange & { readonly bot: string; readonly revision: string };
