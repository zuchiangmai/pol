/* The archive as a closed city shows it (zumind 0184): what it holds, and nothing the person may add, change or send.
   Every place to add, every channel's 添加 and every block's comment, sharer and 「…」 go; what is shown stays. It draws
   nothing and reads no records. */
import type { Archive, Block, BlockMay, Chan } from "../../model.ts";

const NO_ADD: Chan["may"] = { add: false, file: false };
const NO_CHANGE: Omit<BlockMay, "see"> = { talk: false, share: false, open: false, hide: false, drop: false, mine: false };

/** `w` with no `may` but `see`, and no place to add to. */
export function viewOnly(w: Archive): Archive {
  const chans = new Map<string, Chan>();
  for (const [id, c] of w.chans) chans.set(id, c.may.add || c.may.file ? { ...c, may: NO_ADD } : c);
  const blocks = new Map<string, Block>();
  for (const [id, b] of w.blocks) blocks.set(id, { ...b, may: { see: b.may.see, ...NO_CHANGE } });
  return { ...w, chans, blocks, dests: [] };
}
