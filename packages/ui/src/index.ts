// @pol/ui: the device's React layer, after DeepSeek Harness (zumind 0144).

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
export { type AppSignal, type OsCity, type OsCityWindow, type OsRole, type SheetMount, shortName, signalled, type ViewOs } from "./os.ts";
export { UiService } from "./service.ts";
export { sourceOf } from "./standard.ts";
