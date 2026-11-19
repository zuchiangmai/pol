/* Where a kept file is fetched from, as V0.2 had it (sibian-os src/lib/media.js mediaPath): /files/<SHA-256>.
   pol's file service is not here yet, so the address answers nothing; the deck's 下载 link keeps its place until it is. */
export const mediaPath = (hash) => "/files/" + hash;
