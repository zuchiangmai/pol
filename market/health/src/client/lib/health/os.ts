import type { OsHandle } from "../os-types.ts";

export type HealthOs = Pick<OsHandle, "me"> & {
  detach: NonNullable<OsHandle["detach"]>;
  box: NonNullable<OsHandle["box"]>;
  scratch: NonNullable<OsHandle["scratch"]>;
};
