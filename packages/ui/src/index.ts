// @pol/ui: the device's React layer, after DeepSeek Harness (zumind 0144).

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

/**
 * What the page's plugins add to every component's standard kit, each its own (the layout's usePanelInfo); merged into
 * dsh's GlobalStandardProps (dsh.ts). A plugin adds to it with `declare module "@pol/ui"`, so that this layer knows
 * none of them.
 */
// biome-ignore lint/suspicious/noEmptyInterface: the page's plugins add to it
export interface ShellKit {}

/**
 * The Component Factories the page's plugins define (ui-city's city.bar, city.line, city.button); merged into dsh's
 * SlotFactoryMap (dsh.ts) the same way.
 */
// biome-ignore lint/suspicious/noEmptyInterface: the page's plugins add to it
export interface ShellFactories {}
export { sourceOf } from "./standard.ts";
