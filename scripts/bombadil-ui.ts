import { always, eventually } from "@antithesishq/bombadil";
import { type ActionTemplate, actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import { back, clicks, forward, inputs, scroll } from "@antithesishq/bombadil/browser/defaults/actions";
import {
  CITY_AND_WORKSHOP_ROUTES,
  type FuzzRouteSpec,
  isRootHealthy,
  navigateWindowRoute,
  readUiHealth,
  SHELL_ROUTES,
} from "./bombadil-ui-health.ts";

export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

const uiHealth = extract((state) => readUiHealth<Element, HTMLImageElement>(state));

function registerRouteAction(spec: FuzzRouteSpec): () => ActionTemplate {
  return registerCustomAction(spec.name, async (_document, window) => {
    navigateWindowRoute(window, spec.path);
  });
}

const cityAndWorkshopRouteActions = CITY_AND_WORKSHOP_ROUTES.map(registerRouteAction);
const shellRouteActions = SHELL_ROUTES.map(registerRouteAction);
const openDesk = cityAndWorkshopRouteActions[0] ?? registerRouteAction({ name: "openDesk", path: "/" });

const validHandleTyping = actions(() =>
  uiHealth.current.pathname === "/new" ? [{ TypeText: { text: { Regexp: "fuzz[a-z0-9]{4,8}" } } }] : [],
);

const leaveAuthLoop = actions(() =>
  uiHealth.current.pathname === "/receive" || uiHealth.current.pathname === "/upgrade/key" ? [openDesk()] : [],
);

const openCityAndWorkshopRoutes = actions(() => cityAndWorkshopRouteActions.map((trigger) => trigger()));

const openShellRoutes = actions(() => shellRouteActions.map((trigger) => trigger()));

export const waitWhileBooting = actions(() => ["Wait"]).when(() => !uiHealth.current.ready && !uiHealth.current.bootFailed);

export const exploreMountedPol = weighted([
  [100, clicks],
  [80, inputs],
  [40, validHandleTyping],
  [50, scroll],
  [25, openCityAndWorkshopRoutes],
  [15, leaveAuthLoop],
  [10, openShellRoutes],
  [8, back],
  [2, forward],
  [1, actions(() => ["Wait"])],
]).when(() => uiHealth.current.ready);

export const polBootsReady = eventually(() => uiHealth.current.ready).within(20, "seconds");

export const rootStaysMountedAndHealthy = always(() => isRootHealthy(uiHealth.current));

export const noHorizontalOverflow = always(() => !uiHealth.current.horizontalOverflow);

export const noBrokenImages = always(() => uiHealth.current.brokenImageCount === 0);

export const noObjectStringLeaks = always(() => !uiHealth.current.leaksObjectString);
