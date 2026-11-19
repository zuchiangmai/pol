/* pol：浮层（Radix 的 Portal）默认挂到 body 上，那里没有 V0.2 的底层样式（它们都收在 .v02 里）。
   界面服务在 body 上放一个带 .v02 的盒子（packages/ui service.ts），浮层挂进这里。 */
export const scopeHost = (): HTMLElement | undefined => document.querySelector<HTMLElement>(".ui-portals") ?? undefined;
