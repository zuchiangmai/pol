/* pol：浮层（Radix 的 Portal）统一挂进界面服务放在 body 上的 .ui-portals（@pol/ui service.ts），与页面主体分层。 */
export const scopeHost = (): HTMLElement | undefined => document.querySelector<HTMLElement>(".ui-portals") ?? undefined;
