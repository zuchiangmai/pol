// What 大使馆's 本城的应用 hands its view (ctx.views.show("city-apps.list", api)).
// The plugin is packages/app-workshop: the apps in the city's workshop, which
// of them the city installs for everyone (app/default) and which it has taken
// down (app/takedown), each signed by a coordinator in office (zumind 0123–
// 0127). The view came with pol: packages/ui/src/views/city-apps/, in the
// place 大使馆 leaves for it (embassy.apps).

/** One app in the city's workshop, as a coordinator manages it. */
export interface CityApp {
  readonly id: string;
  /** Its name as the person reads it. */
  readonly title: string;
  /** What it does, in a line. */
  readonly summary: string;
  /** The city installs it for everyone: a coordinator set it, or it came with pol as a default. */
  readonly byDefault: boolean;
  /** Taken down in this city: not offered, and switched off where it is installed. */
  readonly down: boolean;
}

export interface CityAppsApi {
  /** The apps in the city's workshop, in the workshop's order; empty until it is read. */
  apps(): readonly CityApp[];
  /** The person holds a coordinator's office now: only then may they change anything here. */
  coordinator(): boolean;
  /** Installs the app for everyone in the city, or stops doing so (app/default). */
  setDefault(id: string, on: boolean): Promise<void>;
  /** Takes the app down in the city, or puts it back (app/takedown). */
  setDown(id: string, on: boolean): Promise<void>;
  /** Called when what the readers answer changed; returns the way to stop. */
  onChange(listener: () => void): () => void;
}
