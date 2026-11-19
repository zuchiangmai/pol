// What pol adds for V0.2's views to show a file a record points at. V0.2 gave
// a view an address on its server (lib/media.js); in pol the bytes are on
// this device first and on the city's host after (ctx.files), and a view asks
// the shell for something to show by the file's CID (os.file).

import { type ImgHTMLAttributes, type ReactNode, useEffect, useState } from "react";
import type { ViewOs } from "../os.ts";

/** The address to show the file by, once known; "" while it is asked for, and when no one has the file. */
export function useFile(os: Pick<ViewOs, "file">, cid: string | undefined, type?: string): string {
  return useFileState(os, cid, type).url;
}

/**
 * The address to show the file by, as `useFile`, and `missing`: asked for, and neither this device nor the city's
 * host has it (a file V0.2 did not keep, say).
 */
export function useFileState(os: Pick<ViewOs, "file">, cid: string | undefined, type?: string): { url: string; missing: boolean } {
  const [got, setGot] = useState({ url: "", missing: false });
  useEffect(() => {
    if (!cid) return undefined;
    let gone = false;
    let release: (() => void) | undefined;
    os.file(cid, type).then(
      (shown) => {
        if (!shown) {
          if (!gone) setGot({ url: "", missing: true });
          return;
        }
        if (gone) shown.release();
        else {
          release = shown.release;
          setGot({ url: shown.url, missing: false });
        }
      },
      () => {
        if (!gone) setGot({ url: "", missing: true });
      },
    );
    return () => {
      gone = true;
      release?.();
      setGot({ url: "", missing: false });
    };
  }, [os, cid, type]);
  return got;
}

/** A picture by its CID. Draws nothing until the bytes are at hand. */
export function FileImage({
  os,
  cid,
  type,
  ...rest
}: { readonly os: Pick<ViewOs, "file">; readonly cid: string | undefined; readonly type?: string } & ImgHTMLAttributes<HTMLImageElement>): ReactNode {
  const url = useFile(os, cid, type);
  // biome-ignore lint/a11y/useAltText: the caller gives alt with the other attributes
  return url === "" ? null : <img {...rest} src={url} />;
}
