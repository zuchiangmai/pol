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

// biome-ignore lint/suspicious/noEmptyInterface: the page's plugins add to it
export interface ShellKit {}

// biome-ignore lint/suspicious/noEmptyInterface: the page's plugins add to it
export interface ShellFactories {}
export {
  type BindCommandsOptions,
  type BoundCallOptions,
  type BoundCommand,
  type BoundCommands,
  bindCommands,
  bindUnwrappedCommands,
  createObjectUrlPool,
  type NamesSnapshot,
  namesCell,
  type ObjectUrlLease,
  type ObjectUrlPool,
} from "./helpers.ts";
export { sourceOf } from "./standard.ts";
export { tilesOf } from "./tile.ts";
