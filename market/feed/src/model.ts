import type { FeedRow, Source } from "@pol/app-kit";
import type { FeedCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.feed": FeedModel;
  }
}

interface FeedCity {
  readonly id: string;
  readonly name: string;
}

export interface FeedView {
  readonly loaded: boolean;
  readonly city: FeedCity | null;
  readonly items: readonly FeedRow[];
}

export interface FeedModel {
  readonly sources: { readonly feed: Source<FeedView> };
  readonly commands: FeedCommands;
}
