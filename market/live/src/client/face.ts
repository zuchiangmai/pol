import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import type { Live, LiveEvent, LiveModel, Room } from "../model.ts";
import type { LiveStoreProps } from "./store.ts";

export interface LiveFace {
  readonly hooks: {
    readonly live: Source<Live>;
    readonly now: Source<number>;
  };

  readonly say: LiveModel["say"];
  readonly like: LiveModel["like"];
  readonly hide: LiveModel["hide"];
  readonly restore: LiveModel["restore"];
  readonly mark: LiveModel["mark"];
  readonly unmark: LiveModel["unmark"];
  readonly seal: LiveModel["seal"];
  readonly draftAbout: LiveModel["draftAbout"];

  follow(id: string): () => void;

  backTo(fallback: InternalRoute): InternalRoute;
}

export type LiveProps = MainProps<LiveFace, "live">;
export type LivePageProps = LiveProps & LiveStoreProps;
export type RoomProps = LivePageProps & { readonly e: LiveEvent; readonly room: Room };
export type T = LiveProps["t"];
