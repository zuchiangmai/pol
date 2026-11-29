/** How a person is shown while no name is known for them (@pol/contract/names). */
export { shortName } from "@pol/contract/names";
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

// biome-ignore lint/suspicious/noEmptyInterface: the page's plugins add to it
export interface ShellKit {}

// biome-ignore lint/suspicious/noEmptyInterface: the page's plugins add to it
export interface ShellFactories {}
export { sourceOf } from "./standard.ts";
