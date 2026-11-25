/* pol: VALD ForceDecks指标，按测试类型分组（代码 x:fd/<类型小写>/<指标>；现在有 CMJ）：mirobody 目录里没有的。手写，只增不改。
   码表和后端的 fd 白名单一一对应，两边一起改：后端的共用向量 fd-metrics.json 拷在 test/fixtures/fd/，fd-catalog.test.ts 核对每一行都在这里、单位逐字一样
   （后端只发和这里一模一样的单位串；units.ts 不为这些量纲换算）。名字是 ForceDecks 界面上的英文叫法（Windows 端 W0 核对的目录）。
   都是 instant；countermovement_depth 是负数（ForceDecks 照这样显示），不是异常值。body_mass 只在这里，不进「体重」（loinc:29463-7）。 */
import type { CatalogRow } from "./catalog.data.ts";

/** Each test's rows, by the test's lower-case name (the code's middle part) */
export const FD_BY_TEST: Readonly<Record<string, readonly CatalogRow[]>> = {
  cmj: [
    ["x:fd/cmj/jump_height_imp_mom", "Jump Height (Imp-Mom)", "cm", "instant"],
    ["x:fd/cmj/jump_height_flight_time", "Jump Height (Flight Time)", "cm", "instant"],
    ["x:fd/cmj/rsi_modified", "RSI-modified", "m/s", "instant"],
    ["x:fd/cmj/flight_time", "Flight Time", "ms", "instant"],
    ["x:fd/cmj/contraction_time", "Contraction Time", "ms", "instant"],
    ["x:fd/cmj/eccentric_duration", "Eccentric Duration", "ms", "instant"],
    ["x:fd/cmj/concentric_duration", "Concentric Duration", "ms", "instant"],
    ["x:fd/cmj/peak_power", "Peak Power", "W", "instant"],
    ["x:fd/cmj/peak_power_bm", "Peak Power / BM", "W/kg", "instant"],
    ["x:fd/cmj/concentric_mean_force_bm", "Concentric Mean Force / BM", "N/kg", "instant"],
    ["x:fd/cmj/concentric_impulse", "Concentric Impulse", "N.s", "instant"],
    ["x:fd/cmj/countermovement_depth", "Countermovement Depth", "cm", "instant"],
    ["x:fd/cmj/concentric_peak_velocity", "Concentric Peak Velocity", "m/s", "instant"],
    ["x:fd/cmj/eccentric_braking_rfd", "Eccentric Braking RFD", "N/s", "instant"],
    ["x:fd/cmj/body_mass", "Bodyweight in Kilograms", "kg", "instant"],
  ],
};

/** Every ForceDecks row, all tests */
export const FD_METRICS: readonly CatalogRow[] = Object.values(FD_BY_TEST).flat();
