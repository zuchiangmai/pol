// The services an app's compartment can be given, as the app's kit hands their types to the app: they are the
// contract's (packages/contract app.ts), which the device's kernel implements.

import type { PAGE_SERVICES } from "@pol/contract/app";

export * from "@pol/contract/app";

export type PageService = (typeof PAGE_SERVICES)[number];
