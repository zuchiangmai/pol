# `public/near`

Browser `iroh` endpoint used by `@pol/near` (`packages/near/src/device.ts`): a compiled WebAssembly binary (`near_bg.wasm`, ~2 MB) and `wasm-bindgen` glue module (`near.js`), carried over byte-for-byte from V0.2 (`sibian-os`). Loaded on demand only when Local Transfer first opens a nearby session (`near.js` fetches sibling `near_bg.wasm`), and listed under `ON_DEMAND` in `public/sw.js` so service worker install never prefetches it.

## Provenance

| Field | Value |
|---|---|
| Upstream repo | V0.2 (`sibian-os`) at commit `9e3de15a` (last touched in `e3dbd4fe`) |
| Upstream paths | `src/services/near/wasm/near.js`, `src/services/near/wasm/near_bg.wasm` |
| Rust crate | `wasm/near` (`Cargo.toml`, `Cargo.lock`, `src/lib.rs`) |
| `iroh` version | `1.3.0` (`iroh` and `iroh-base` pinned to `=1.3.0`; host `iroh-relay` must match) |
| `wasm-bindgen` | `0.2.122` |
| SHA-256 | `near.js`: `624b166a705c8e5a8230c8eafc8d4e8e2fb3b831b327f5965bd0e09192f32729`; `near_bg.wasm`: `53280ac38e24c9d95e734c573f6eae860153c76bd3f1c8cccc3d5dee5a0da183` |

Wire ALPN is `sibian/near/1` with custom transport ID `0x53424e` for wire compatibility with V0.2 devices; changing either breaks cross-version discovery.

## Rebuilding

Modify `wasm/near` in the archived V0.2 checkout (`scripts/near-wasm.sh`), rebuild, and copy both artifacts here:

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.122   # must match Cargo.lock
cd <v02-checkout>/wasm/near
cargo build --release
wasm-bindgen target/wasm32-unknown-unknown/release/near.wasm --out-dir <out-dir> --target web --weak-refs --no-typescript
```

Whenever upgrading `iroh`, upgrade the host's deployed `iroh-relay` in lockstep and update the provenance table above.
