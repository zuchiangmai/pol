# public/near

同网（`packages/device/src/near.ts`）在浏览器里用的 iroh 端点：一段 wasm 和 wasm-bindgen 生成的胶水脚本。原样搬自 V0.2，一个字节没改。在地传输第一次打开同网时，页面才载入 `near.js`，它再取旁边的 `near_bg.wasm`（约 2 MB）；service worker 不在安装时预取这个文件夹（`public/sw.js` 的 `ON_DEMAND`）。

## 来源

| 项 | 值 |
|---|---|
| 仓库 | V0.2（sibian-os），提交 `9e3de15a`；这两个文件最后一次改动在 `e3dbd4fe` |
| 文件 | `src/services/near/wasm/near.js`、`src/services/near/wasm/near_bg.wasm` |
| 源码 | Rust crate `wasm/near`（`Cargo.toml`、`Cargo.lock`、`src/lib.rs`） |
| iroh | 1.3.0（`iroh`、`iroh-base` 钉 `=1.3.0`）；主机那边的 iroh-relay 要同一个版本 |
| wasm-bindgen | 0.2.122 |
| sha256 | `near.js` `624b166a705c8e5a8230c8eafc8d4e8e2fb3b831b327f5965bd0e09192f32729`；`near_bg.wasm` `53280ac38e24c9d95e734c573f6eae860153c76bd3f1c8cccc3d5dee5a0da183` |

协议名是 `sibian/near/1`，直连这条自定义传输的编号是 `0x53424e`：和 V0.2 的设备互通，改了就连不上。

## 重编

在 V0.2 的仓库里改 `wasm/near`，照它的 `scripts/near-wasm.sh` 编，再把两个文件拷过来：

```bash
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.122   # 和 Cargo.toml 锁的一样
cd <V0.2>/wasm/near
cargo build --release
wasm-bindgen target/wasm32-unknown-unknown/release/near.wasm --out-dir <输出目录> --target web --weak-refs --no-typescript
```

换 iroh 版本时，主机部署的 iroh-relay 一起换，并改上面的来源表。
