// 健康 reads its backend's address from here (packages/ui/src/views/health,
// the view not rewritten, whose imports stay as they are); it is
// ../health-backend.ts's, which 健康服务台 reads too.
export * from "../health-backend.ts";
