declare module "virtual:pol-shipped" {
  import type { ShippedEntry } from "@pol/contract/market";

  const shipped: readonly ShippedEntry[];
  export default shipped;
}

declare module "virtual:pol-platform" {
  export { deviceShell, workshopPageModules } from "@pol/bundle-device/shell";
  export { pageShell } from "@pol/bundle-page/shell";
  export const specifiers: NonNullable<import("@pol/ui/release").PageFiles["specifiers"]>;
}
