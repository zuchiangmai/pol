export const ETHNICITIES = ["Asian", "Caucasian", "AfroAmerican", "Hispanic", "Japanese", "Other"] as const;
export type Ethnicity = (typeof ETHNICITIES)[number];
export const BIRTH = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;
