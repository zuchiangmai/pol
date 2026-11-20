// V0.2's JavaScript is carried over as it is and is not type-checked: whatever a .ts or .tsx file imports from it is
// `any`, as far as the compiler goes. A .d.ts beside a .js file (i18n.d.ts) says more where strict code needs it.
declare module "*.js";
declare module "*.jsx";
