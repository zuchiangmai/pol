// What is left of 园地's old contract with the view that came with pol: the
// rule for a name in the city, which the identity pages (ui-identity
// pages.ts) and the site kinds (kinds/site.ts) still import from here. 园地's
// model and its types are its own now (market/garden/src/model.ts).

/** A name as the city's host takes it (garden/name; the site's address /@name): 2 to 32 of a-z, 0-9 and "-", not at either end. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
