import { recapSource } from "@pol/app-kit";
import { utf8 } from "@pol/zu";
import type { LearningView, StudyProject } from "./learning-types.ts";
import type { RemoteAgentGetPayload } from "./remote.ts";

export function selectedProject(view: Pick<LearningView, "bot" | "current" | "projects"> | undefined, bot: string) {
  return view?.bot === bot && view.current ? view.projects.find((item) => item.id === view.current) : undefined;
}

export function canContinueProject(project: StudyProject | undefined, projectId: string | undefined, job: string) {
  return project ? project.id === projectId && project.jobs.includes(job) : projectId === undefined;
}

interface ProjectSources {
  readonly owner: string;
  readonly bot: string;
  readonly readable: (job: string) => boolean;
  readonly get: (job: string) => Promise<RemoteAgentGetPayload | undefined>;
  readonly draft: (job: string, live: RemoteAgentGetPayload) => Promise<string | undefined>;
  readonly event: (ref: string) => string | undefined;
}

function limit(value: string | undefined, count: number) {
  return value
    ? Array.from(value.slice(0, count * 2))
        .slice(0, count)
        .join("")
        .trim()
    : undefined;
}

export function recentProjectJobs(project: StudyProject) {
  return [...new Set(project.jobs)].slice(-4).reverse();
}

export async function projectContext(project: StudyProject, sources: ProjectSources): Promise<string> {
  const recent = recentProjectJobs(project);
  const tasks = await Promise.all(
    recent.map(async (job) => {
      if (!sources.readable(job)) return "unknown";
      const live = await sources.get(job).catch(() => undefined);
      if (
        !live ||
        live.job !== job ||
        (live.projectId && live.projectId !== project.id) ||
        live.owner !== sources.owner ||
        live.bot !== sources.bot ||
        live.tainted ||
        !sources.readable(job)
      )
        return "unknown";
      const draft =
        live.state === "done" && live.deliverables?.some((item) => item.kind === "post_article")
          ? await sources.draft(job, live).catch(() => undefined)
          : undefined;
      if (!sources.readable(job)) return "unknown";
      const trigger = live.events.findLast((event) => event.kind === "routine");
      const ref = trigger && recapSource(trigger.data)?.event;
      return {
        job: limit(job, 120),
        state: limit(live.state, 24),
        ...(live.plan?.length
          ? { completedSteps: live.plan.filter((step) => step.status === "done").length, totalSteps: live.plan.length }
          : {}),
        ...(ref ? { event: limit(sources.event(ref), 64) || "unknown" } : {}),
        draft: limit(draft, 80) || "unknown",
      };
    }),
  );
  const payload = { id: limit(project.id, 64), title: limit(project.title, 80), brief: limit(project.brief, 600), tasks };
  while (tasks.length && utf8(JSON.stringify(payload)).byteLength > 4096) tasks.pop();
  if (utf8(JSON.stringify(payload)).byteLength > 4096) payload.brief = limit(project.brief, 320);
  return JSON.stringify(payload);
}
