// 黑客松's record types, all written to the city. Each record names what it is
// about by its key, so a person has one of each at one path and writing again
// replaces it:
//
//   hack/setup    key: the event's ref. Criteria, judges, mode, deadline,
//                 team size. Counts from the event's host or a coordinator.
//   hack/project  key: its own. The project as handed in; its ref is its id.
//   hack/edit     key: the project's ref. A member rewrites the whole
//                 project, or { gone: true } withdraws it.
//   hack/join     key: the event's ref. An invited person joins a project,
//                 or with off: true leaves it. One per person and event:
//                 joining another replaces it, as a person is in one project.
//   hack/score    key: the project's ref. A judge's 1–5 mark per criterion.
//   hack/rank     key: the event's ref. A judge's order of the projects.
//   hack/open     key: the event's ref. The results are published: the CIDs
//                 of the score and rank records that count.
//
// The first four fields of hack/setup and those of hack/project are pol's
// first version's; the rest came with V0.2's hackathon. Anyone can sign any
// of these, so every one is judged where it is read (rules.ts).

import { type Infer, record, s } from "@pol/app-kit";

const Did = s.text(512);
// Links and files are checked loosely here and cleaned where they are read, as V0.2 did: one bad link does not lose the project.
const Links = s.optional(s.array(s.object({ url: s.string(2000) }), 50));
const Files = s.optional(s.array(s.object({ file: s.string(200) }), 50));

const SetupBody = s.object({
  criteria: s.array(s.text(40), 6),
  judges: s.array(Did, 50),
  /** pol's first version: false closes submissions. */
  open: s.boolean(),
  /** Left out: on. */
  on: s.optional(s.boolean()),
  mode: s.optional(s.oneOf("score", "rank")),
  /** One weight per criterion, 1–5; left out: 1. */
  weights: s.optional(s.array(s.int(), 6)),
  /** Submissions close at this moment; left out: when the event ends. */
  due: s.optional(s.int()),
  /** The most people in one team. */
  team: s.optional(s.int()),
});
const ProjectBody = s.object({
  event: s.string(600),
  title: s.text(80),
  about: s.string(4000),
  /** pol's first version: one link. */
  link: s.optional(s.string(2000)),
  /** The creator and the people invited. */
  members: s.array(Did, 20),
  line: s.optional(s.string(140)),
  links: Links,
  files: Files,
});
const EditBody = s.object({
  gone: s.optional(s.boolean()),
  title: s.optional(s.string(80)),
  line: s.optional(s.string(140)),
  about: s.optional(s.string(4000)),
  members: s.optional(s.array(Did, 20)),
  links: Links,
  files: Files,
});

export type SetupBody = Infer<typeof SetupBody>;
export type ProjectBody = Infer<typeof ProjectBody>;
export type EditBody = Infer<typeof EditBody>;
export type JoinBody = { readonly project: string; readonly off?: boolean };
export type ScoreBody = { readonly scores: readonly number[] };
export type RankBody = { readonly order: readonly string[] };
export type OpenBody = { readonly ids: readonly string[] };

export const Setups = record("hack/setup", SetupBody);
export const Projects = record("hack/project", ProjectBody);
export const Edits = record("hack/edit", EditBody);
export const Joins = record<JoinBody>("hack/join", s.object({ project: s.string(600), off: s.optional(s.boolean()) }));
export const Scores = record<ScoreBody>("hack/score", s.object({ scores: s.array(s.number(), 6) }));
export const Ranks = record<RankBody>("hack/rank", s.object({ order: s.array(s.string(600), 500) }));
export const Opens = record<OpenBody>("hack/open", s.object({ ids: s.array(s.string(200), 5000) }));

export const TYPES = [Setups, Projects, Edits, Joins, Scores, Ranks, Opens].map((r) => r.type);
