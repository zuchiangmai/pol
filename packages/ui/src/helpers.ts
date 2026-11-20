// What an app's interface plugin takes from the React layer, besides the
// widget library (@pol/ui-kit: Chevron, Sheet, Unsent, zoneSuffix and the
// rest) and its own components (packages/ui/README.md):
//
//   fmt          dates, times, numbers and lists in the person's language
//   withSaid     a model's actions, saying what they throw in the person's words
//   PAGE_VERSION the version of the page (this package's), for what is measured on it
//   defineStore  dsh's store declaration: the state a registration's `store` keeps for its components
//                (what several of them share, or what is to be kept, such as words typed halfway)

export { defineStore } from "@deepseek-ai/dsh-client-store";
export { withSaid } from "./said/index.ts";
export { fmt } from "./v02/lib/i18n.js";
export { VERSION as PAGE_VERSION } from "./version.ts";
