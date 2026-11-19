/* 健康模块用到的 os 成员：形状取自 src/lib/os.d.ts 的 OsHandle，不另写一份。
   box、detach、scratch 在 OsHandle 里是可选的（清单没写就没有），这里要求有：健康的清单都写了。 */
import type { OsHandle } from "../os-types.ts";

export type HealthOs = Pick<OsHandle, "me" | "didOf"> & {
  detach: NonNullable<OsHandle["detach"]>;
  box: NonNullable<OsHandle["box"]>;
  scratch: NonNullable<OsHandle["scratch"]>;
};
