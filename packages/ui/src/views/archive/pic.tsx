// pol's: a block's picture by its CID (ArcBlock.pic), where V0.2 drew <img src={b.src}>. The bytes are on this
// device at once and fetched from the city's host otherwise; the <img> keeps V0.2's attributes and classes.

import type { ImgHTMLAttributes, ReactNode } from "react";
import type { ViewOs } from "../../os.ts";
import { FileImage } from "../../v02/file.tsx";

export function Pic({
  api,
  b,
  ...rest
}: {
  readonly api: { readonly os?: Pick<ViewOs, "file"> };
  readonly b: { readonly pic?: string; readonly picType?: string };
} & ImgHTMLAttributes<HTMLImageElement>): ReactNode {
  if (!api.os || !b.pic) return null;
  return <FileImage os={api.os} cid={b.pic} type={b.picType || undefined} {...rest} />;
}
