/* geohash：把经纬度折成一个格子号。每多一位格子小一圈，7 位大约 150 米见方。
   同网只把格子号报给服务器（server/near.py 的 gh_encode、around 是同一套），不报坐标。 */
// @ts-check
const B32 = "0123456789bcdefghjkmnpqrstuvwxyz";

/** @param {number} lat @param {number} lng @param {number} [n] */
export function geohash(lat, lng, n = 7) {
  const la = [-90, 90], lo = [-180, 180];
  let out = "", bits = 0, v = 0, even = true;
  while (out.length < n) {
    const [rng, x] = even ? [lo, lng] : [la, lat];
    const mid = (rng[0] + rng[1]) / 2;
    v <<= 1;
    if (x >= mid) { v |= 1; rng[0] = mid; } else rng[1] = mid;
    even = !even;
    if (++bits === 5) { out += B32[v]; bits = 0; v = 0; }
  }
  return out;
}
