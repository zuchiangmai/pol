// @pol/ui: the device's React layer, after DeepSeek Harness (zumind 0144).

/** How a person is shown while no name is known for them (packages/device names.ts). */
export { shortName } from "@pol/device";
export type {
  AppEntry,
  CityNow,
  EntryProps,
  FactoryProps,
  LinkNow,
  MainProps,
  Me,
  RenderSlot,
  RenderSlotOf,
  SlotRegistry,
  SlotScopeAdapter,
  Source,
  SourceHook,
  StandardSourceBinding,
  TileNow,
  UiRenderer,
} from "./dsh.ts";
export { UiService } from "./service.ts";
export { sourceOf } from "./standard.ts";
