// What 出品's two sides share (packages/ui/README.md): the object layer
// (index.ts, push.ts) provides this model as the service model.push, and the
// interface plugin (client/) draws it. Types only, and the one limit both
// sides hold a summary to; neither side imports the other's code.

import type { Source } from "@pol/app-kit/source";
import type { Manifest, PublishedApp } from "@pol/device";

declare module "cordis" {
  interface Context {
    /** 出品's model, provided by its own plugin (a core plugin, with its real ctx: zumind 0132). */
    "model.push": PushModel;
  }
}

/** The longest summary the workshop's card shows whole: the form holds a summary to it; the record has no limit. */
export const SUMMARY_MAX = 40;

/** One of the person's apps as 出品 shows it. */
export interface PushApp extends PublishedApp {
  /** True while the record that says where it stands (its latest listing, or its withdrawal) was written here and the city's host has not kept it yet. */
  readonly pending: boolean;
}

/** 出品 as it last read the records on this device. A part that did not change keeps its reference. */
export interface Push {
  /** The city this device lives in; empty when it lives in none. */
  readonly city: string;
  /** The city's name as the config says it: the source word 本城, or the city's own name. */
  readonly label: string;
  /** False until the records have been read once. */
  readonly loaded: boolean;
  /** Whether the person on this device lives in the city: only residents publish (0124). */
  readonly resident: boolean;
  /** The name on the person's own card in the city; empty while they have none. */
  readonly myName: string;
  /** The person's own apps in the city, newest first. */
  readonly apps: readonly PushApp[];
  /** The city services loaded on this device. */
  readonly services: readonly string[];
  /** Why the last reading failed; undefined when it did not. */
  readonly error: string | undefined;
}

/** An app file as read: its name and size, its text, and what its manifest says; no manifest: not a pol app. */
export interface Code {
  readonly file: string;
  readonly size: number;
  readonly text: string;
  readonly manifest: Manifest | undefined;
}

/** What the person writes of an app, as the form holds it. */
export interface Details {
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly version: string;
  readonly color: string;
  readonly icon: string;
}

/** The first version of an app: its short name, what the person wrote, and its code. */
export interface NewApp extends Details {
  readonly name: string;
  readonly code: string;
}

/**
 * A change to a published app: its details, a new version, or both. No code: the current version's is kept; the same
 * code at the current number changes the details only.
 */
export interface Change extends Details {
  readonly notes: string;
  readonly code?: string | undefined;
}

export interface PushModel {
  readonly sources: { readonly push: Source<Push> };
  /** Reads an app file's manifest from its text. */
  inspect(file: { readonly name: string; readonly size: number; readonly text: string }): Promise<Code>;
  /** Publishes the first version of an app; answers its ID. */
  publish(app: NewApp): Promise<string>;
  /** Publishes a new version of one of the person's apps, or its details again. */
  release(id: string, change: Change): Promise<void>;
  /** Withdraws one of the person's apps from the workshop (`ok`), or puts it back. */
  withdraw(id: string, ok: boolean): Promise<void>;
}
