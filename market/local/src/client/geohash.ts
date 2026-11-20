// geohash: a latitude and longitude folded into the name of a cell. Each more
// letter is a smaller cell; seven are about 150 metres across. 同网 is told
// only the cell (packages/host near.ts reads the same scheme), never where the
// device is.

const B32 = "0123456789bcdefghjkmnpqrstuvwxyz";

export function geohash(lat: number, lng: number, n = 7): string {
  const la: [number, number] = [-90, 90];
  const lo: [number, number] = [-180, 180];
  let out = "";
  let bits = 0;
  let v = 0;
  let even = true;
  while (out.length < n) {
    const [range, x] = even ? [lo, lng] : [la, lat];
    const mid = (range[0] + range[1]) / 2;
    v <<= 1;
    if (x >= mid) {
      v |= 1;
      range[0] = mid;
    } else range[1] = mid;
    even = !even;
    if (++bits === 5) {
      out += B32[v];
      bits = 0;
      v = 0;
    }
  }
  return out;
}
