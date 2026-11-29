import type { PAGE_SERVICES } from "@pol/contract/app";

export * from "@pol/contract/app";

export type PageService = (typeof PAGE_SERVICES)[number];
