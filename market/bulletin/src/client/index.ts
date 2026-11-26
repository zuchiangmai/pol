// 布告栏's interface plugin, wired with `defineClient`: injects `slots` and
// `model.bulletin`, wraps coordinator actions with `withSaid`, and registers
// `BulletinPage` into `main`.

import { defineClient } from "@pol/ui/helpers";
import type { BulletinModel } from "../model.ts";
import { type BulletinFace, BulletinPage } from "./page.tsx";

export const { inject, apply } = defineClient<BulletinModel, BulletinFace, "bulletin">({
  name: "bulletin",
  Page: BulletinPage,
  face: (model, said) => ({
    hooks: model.sources,
    ...said({ post: model.post, takeDown: model.takeDown }),
  }),
});
