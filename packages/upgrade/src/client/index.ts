// @pol/upgrade/client: the upgrade's interface, React, in the plugin's own
// package (zumind 整理/2026-11-20-前端质量标准.md, rule 1). The React layer
// loads it the first time the upgrade row shows its guide
// (packages/ui/src/views/upgrade), and the shell draws it at /upgrade. What it
// reads and does is the guide's model (../guide.ts), handed to it as `api`.

export { UpgradeGuide, type UpgradeGuideProps } from "./guide.tsx";
