declare module "virtual:pol-shipped" {
  import type { ShippedEntry } from "@pol/contract/market";

  const shipped: readonly ShippedEntry[];
  export default shipped;
}
