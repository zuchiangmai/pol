import { cell, derive, type Source } from "@pol/app-kit";
import { bindCommands, createObjectUrlPool } from "@pol/ui/helpers";
import { LOCAL_MAX_BYTES, type LocalModel, type LocalNearbyState } from "../model.ts";
import type { LocalFace, NearbyView, Sent } from "./page.tsx";

const PICTURE = /^image\/(png|jpeg|gif|webp)$/;

export function createLocalFace(model: LocalModel): { readonly face: LocalFace; readonly dispose: () => void } {
  const cmds = bindCommands(model.commands, "local");
  const thumbs = cell<Readonly<Record<string, string>>>({});
  const seen = new Set<string>();
  const pool = createObjectUrlPool();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let watch: number | undefined;
  let geoToken = 0;
  let saveSeq = 0;

  const revokeAll = (): void => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
    pool.dispose();
    seen.clear();
    if (Object.keys(thumbs.getSnapshot()).length > 0) thumbs.set({});
  };

  const unlocate = (): void => {
    geoToken += 1;
    if (watch !== undefined) globalThis.navigator?.geolocation?.clearWatch(watch);
    watch = undefined;
  };

  const syncThumbs = (snap: LocalNearbyState): void => {
    if (snap.receivedIds.length === 0) {
      if (pool.size > 0 || seen.size > 0) revokeAll();
      return;
    }
    for (const id of snap.receivedIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      void cmds.receive({ id }).then((res) => {
        if (!res.ok || !res.data.bytes || !res.data.item) return;
        const { item, bytes } = res.data;
        if (!PICTURE.test(item.type)) return;
        const { url } = pool.acquire(id, bytes, item.type);
        thumbs.set({ ...thumbs.getSnapshot(), [id]: url });
      });
    }
  };

  const derivedNearby = derive([model.sources.nearby, thumbs], (near, map): NearbyView => ({ ...near, thumbs: map }));

  const nearbySource: Source<NearbyView> = {
    getSnapshot: derivedNearby.getSnapshot,
    subscribe(listener) {
      let on = true;
      const offNear = model.sources.nearby.subscribe(() => syncThumbs(model.sources.nearby.getSnapshot()));
      const offDerived = derivedNearby.subscribe(listener);
      syncThumbs(model.sources.nearby.getSnapshot());
      return () => {
        if (!on) return;
        on = false;
        offDerived();
        offNear();
        unlocate();
        revokeAll();
      };
    },
  };

  const setCode = (code: string): void => {
    if (code === model.sources.nearby.getSnapshot().code) return;
    unlocate();
    if (!code) {
      void cmds.place({ code: "", spot: "" });
      return;
    }
    const geolocation = globalThis.navigator?.geolocation;
    if (!geolocation) {
      void cmds.place({ code, spot: "none" });
      return;
    }
    const token = geoToken;
    void cmds.place({ code, spot: "wait" });
    watch = geolocation.watchPosition(
      (found) => {
        if (token !== geoToken) return;
        void cmds.place({ code, lat: found.coords.latitude, lng: found.coords.longitude, spot: "on" });
      },
      () => {
        if (token !== geoToken) return;
        void cmds.place({ code, cell: "", spot: "none" });
      },
      { enableHighAccuracy: false, maximumAge: 60e3, timeout: 20e3 },
    );
  };

  const toSent = (res: Awaited<ReturnType<typeof cmds.send>>): Sent => {
    if (res.ok) return "sent";
    if (res.error.code === "invalid" && res.error.field === "data") return "big";
    if (res.error.code === "unavailable") return "closed";
    return "failed";
  };

  const sendFile = async (endpoint: string, file: File): Promise<Sent> => {
    if (file.size > LOCAL_MAX_BYTES) return "big";
    const data = new Uint8Array(await file.arrayBuffer());
    return toSent(await cmds.send({ to: endpoint, kind: "file", name: file.name, mime: file.type, data }));
  };

  const sendText = async (endpoint: string, text: string): Promise<Sent> => toSent(await cmds.send({ to: endpoint, kind: "text", text }));

  const save = async (id: string): Promise<boolean> => {
    const res = await cmds.receive({ id });
    if (!res.ok || !res.data.bytes) return false;
    const { item, bytes } = res.data;
    const existing = pool.get(id);
    const lease = existing ? undefined : pool.acquire(`save:${id}:${++saveSeq}`, bytes, item?.type || "application/octet-stream");
    const a = document.createElement("a");
    a.href = existing ?? lease?.url ?? "";
    a.download = item?.file || "file";
    a.click();
    if (lease) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        lease.release();
      }, 2000);
      timers.add(timer);
    }
    return true;
  };

  const copy = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  };

  return {
    face: {
      hooks: { history: model.sources.history, nearby: nearbySource },
      setCode,
      sendFile,
      sendText,
      save,
      copy,
    },
    dispose() {
      unlocate();
      revokeAll();
    },
  };
}
