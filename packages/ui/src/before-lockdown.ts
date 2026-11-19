// What must run before the page freezes the language's shared objects
// (packages/boot sandbox/page.ts, `lockdown()`); the page's entry imports this
// file ahead of that call.
//
// A view that came with pol is plain JavaScript written for a page that is
// not locked down. Most of it does not care. A library that makes its own
// kind of Date and gives it methods of the same names by assignment
// (`TZDate.prototype.getDate = …`) does: once Date.prototype is frozen, such
// an assignment throws, and the views that use the calendar (活动, 健康服务台)
// never load. Evaluated before the freeze, the assignments are ordinary; the
// library's own objects are not the language's, and stay as they are after.

import "@date-fns/tz";
