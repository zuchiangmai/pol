import { domain } from "@pol/locale/words";
import { useEffect, useState } from "react";
import { Bar } from "../bones.tsx";
import { Bones } from "../loading/dots.tsx";
import type { Shape } from "../loading/shapes.ts";
import { type DEVICE_MODEL, deviceTitle } from "./device-names.ts";

const t = domain("health");

export type ReportKind = keyof typeof DEVICE_MODEL;

const KINDS: Readonly<Record<string, ReportKind>> = { seca: "seca", fd: "fd", bike: "bike", dynamo: "dynamo" };
export const reportOf = (sub: string): ReportKind | null => (Object.hasOwn(KINDS, sub) ? (KINDS[sub] as ReportKind) : null);

const FIGURE: Readonly<Record<ReportKind, Shape>> = { seca: "body", fd: "jump", bike: "wheel", dynamo: "grip" };

const SAME_WAIT_MS = 500;
const LONG_MS = 8_000;

const wait = { began: 0, seen: Number.NEGATIVE_INFINITY };

function joinWait(): number {
  const now = Date.now();
  if (now - wait.seen > SAME_WAIT_MS) wait.began = now;
  wait.seen = now;
  return wait.began;
}

function First({ kind }: { kind: ReportKind }) {
  if (kind === "dynamo")
    return (
      <div className="h-card">
        <Bar w="40%" />
        <Bar w="100%" h={12} />
        <Bar w="86%" h={12} />
      </div>
    );
  if (kind === "bike")
    return (
      <>
        <div className="h-card">
          <Bar w="38%" />
          <Bar w="46%" h={34} />
        </div>
        <div className="h-card h-rw-grid">
          {["a", "b", "c", "d"].map((k) => (
            <span key={k}>
              <Bar w="50%" h={12} />
              <Bar w="70%" h={20} />
            </span>
          ))}
        </div>
      </>
    );
  if (kind === "fd")
    return (
      <div className="h-card">
        {["a", "b", "c", "d"].map((k) => (
          <span key={k} className="h-rw-row">
            <Bar w="42%" />
            <Bar w="18%" h={18} />
          </span>
        ))}
      </div>
    );
  return (
    <div className="h-secs">
      {["a", "b", "c"].map((k) => (
        <div key={k} className="h-card">
          <Bar w="38%" />
          <Bar w="30%" h={28} />
          <Bar w="100%" h={10} />
        </div>
      ))}
    </div>
  );
}

export function ReportWait({ kind, silent = false }: { kind: ReportKind; silent?: boolean }) {
  const [began] = useState(joinWait);
  const [age] = useState(() => Date.now() - began);
  const [long, setLong] = useState(age >= LONG_MS);
  useEffect(() => {
    wait.seen = Date.now();
    const timer = setTimeout(() => setLong(true), Math.max(0, began + LONG_MS - Date.now()));
    return () => {
      clearTimeout(timer);
      wait.seen = Date.now();
    };
  }, [began]);
  return (
    <div className="h-rw" style={{ animationDelay: `${200 - age}ms` }}>
      <p className="h-note" role={silent ? undefined : "status"} aria-hidden={silent || undefined}>
        <span className="visually-hidden">{t("Opening {name}", { name: deviceTitle(kind) })}</span>
        {long ? <span className="h-rw-long">{t("Taking a little longer than usual.")}</span> : null}
      </p>
      <Bones shape={FIGURE[kind]}>
        <div className="h-card">
          <Bar w="34%" />
          <Bar w="56%" h={20} />
          <Bar h={120} />
        </div>
        <First kind={kind} />
      </Bones>
    </div>
  );
}
