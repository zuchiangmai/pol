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
