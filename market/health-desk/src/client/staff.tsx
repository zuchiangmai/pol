import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Kit, T } from "./face.ts";
import type { Person, Staff } from "./lib/desk.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { Scan, type ScanAsk } from "./scan.tsx";
import { failText } from "./text.ts";

function passText(t: T, code: string): string {
  switch (code) {
    case "bad":
      return t("This isn’t a desk code.");
    case "clock":
      return t("This code has expired. Ask them to refresh it, then scan again.");
    case "auth":
      return t("The record in this code couldn’t be verified.");
    default:
      return failText(t, code);
  }
}

export function StaffScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const [list, setList] = useState<Staff | null>(null);
  const [drop, setDrop] = useState<Person | null>(null);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  const [naming, setNaming] = useState<{ code: string; name: string; err: string | null } | null>(null);
  const nameOf = (x: Person): string => x.name || x.id.slice(0, 8);
  const failRef = useRef(k.fail);
  failRef.current = k.fail;
  useEffect(() => {
    let dead = false;
    void p.staff().then((r) => {
      if (dead) return;
      if (r.ok) setList(r.body);
      else failRef.current(r.code);
    });
    return () => {
      dead = true;
    };
  }, [p]);
  const add = (): void =>
    setScan({
      title: t("Add Authorized Staff"),
      hint: t("Ask them to open Health Desk and show their desk code."),
      async take(code) {
        if (!code.trim()) return t("Couldn’t read.");
        setNaming({ code: code.trim(), name: "", err: null });
        return true;
      },
    });
  const confirmAdd = async (): Promise<void> => {
    if (!naming) return;
    const name = naming.name.trim();
    if (!name) return setNaming({ ...naming, err: t("Enter a name.") });
    const r = await p.staffAdd(naming.code, name);
    if (!r.ok) return setNaming({ ...naming, err: passText(t, r.code) });
    setList(r.body);
    setNaming(null);
  };
  const remove = async (id: string): Promise<void> => {
    const r = await p.staffRemove(id);
    if (!r.ok) return k.fail(r.code);
    setList(r.body);
  };
  return (
    <>
      <Header title={t("Authorized Staff")} p={p} back={k.home} t={t} />
      {!list ? (
        <Note>{t("Loading…")}</Note>
      ) : (
        <>
          <Group title={t("Admin")}>
            {list.admins.map((u) => (
              <Row key={u.id} name={u.name || t("Admin")} />
            ))}
          </Group>
          <Group title={t("Authorized Staff")}>
            {list.staff.length ? (
              list.staff.map((u) => (
                <Row key={u.id} name={nameOf(u)}>
                  <Button variant="ghost" onClick={() => setDrop(u)}>
                    {t("Remove")}
                  </Button>
                </Row>
              ))
            ) : (
              <Note>{t("No authorized staff yet")}</Note>
            )}
          </Group>
          {naming ? (
            <div className="dk-pad">
              <Input
                label={t("Name")}
                maxLength={40}
                value={naming.name}
                onChange={(e) => setNaming({ ...naming, name: e.target.value, err: null })}
              />
              {naming.err ? <Note>{naming.err}</Note> : null}
              <Button variant="primary" className="dk-block" onClick={() => void confirmAdd()}>
                {t("Add")}
              </Button>
              <Button variant="ghost" className="dk-block" onClick={() => setNaming(null)}>
                {t("Cancel")}
              </Button>
            </div>
          ) : (
            <div className="dk-pad">
              <Button variant="primary" className="dk-block" onClick={add}>
                {t("Scan Desk Code to Add")}
              </Button>
            </div>
          )}
          <Note>{t("Both roles have the same permissions. Only admins can manage the list, which is stored only on the server.")}</Note>
        </>
      )}
      {drop ? (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setDrop(null)}
          title={t("Remove {name}?", { name: nameOf(drop), $key: true })}
          description={t("After they’re removed, they can no longer use the service desk.", { $key: true })}
          cancelLabel={t("Cancel")}
          actionLabel={t("Remove")}
          danger
          onAction={() => void remove(drop.id)}
        />
      ) : null}
      {scan ? <Scan ask={scan} close={() => setScan(null)} lens={p.lens} now={p.now} t={t} /> : null}
    </>
  );
}
