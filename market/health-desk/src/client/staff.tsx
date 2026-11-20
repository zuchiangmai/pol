/* 授权使用者：只有管理员有入口。增＝扫护照码（要新鲜，P17），删＝先确认。名单只存在后端。 */
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useState } from "react";
import type { Kit, T } from "./face.ts";
import type { Staff } from "./lib/desk.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { Scan, type ScanAsk } from "./scan.tsx";
import { failText } from "./text.ts";

/** 后端验护照码不过时说的话（协议 4.6）：bad 不是护照码或是本人的，clock 过期，auth 验不过；别的照常 */
function passText(t: T, code: string): string {
  switch (code) {
    case "bad":
      return t("此码不是护照码");
    case "clock":
      return t("此码已过期，请对方刷新后再扫");
    case "auth":
      return t("码中的记录未通过验证");
    default:
      return failText(t, code);
  }
}

export function StaffScreen({ k }: { readonly k: Kit }): ReactNode {
  const { t, p } = k;
  const [list, setList] = useState<Staff | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  /* pol: the list names DIDs, so a person is shown by their name, else the start of their DID */
  const names = p.useNames((n) => n);
  const nameOf = (did: string): string => names.of(did, did.slice(0, 16));
  useEffect(() => {
    let dead = false;
    void p.staff().then((r) => {
      if (dead) return;
      if (r.ok) setList(r.body);
      else k.fail(r.code);
    });
    return () => {
      dead = true;
    };
  }, []);
  const add = (): void =>
    setScan({
      title: t("添加授权使用者"),
      hint: t("请对方出示护照码"),
      async take(code) {
        if (!code.trim()) return t("无法读取");
        const r = await p.staffAdd(code.trim());
        if (!r.ok) return passText(t, r.code);
        setList(r.body);
        return true;
      },
    });
  const remove = async (did: string): Promise<void> => {
    const r = await p.staffRemove(did);
    if (!r.ok) return k.fail(r.code);
    setList(r.body);
  };
  return (
    <>
      <Header title={t("授权使用者")} back={k.home} t={t} />
      {!list ? (
        <Note>{t("正在读取…")}</Note>
      ) : (
        <>
          <Group title={t("管理员")}>
            {list.admins.map((u) => (
              <Row key={u} name={nameOf(u)} />
            ))}
          </Group>
          <Group title={t("授权使用者")}>
            {list.staff.length ? (
              list.staff.map((u) => (
                <Row key={u} name={nameOf(u)}>
                  <Button variant="ghost" onClick={() => setDrop(u)}>
                    {t("移除")}
                  </Button>
                </Row>
              ))
            ) : (
              <Note>{t("暂无授权使用者")}</Note>
            )}
          </Group>
          <div className="dk-pad">
            <Button variant="primary" className="dk-block" onClick={add}>
              {t("扫护照添加")}
            </Button>
          </div>
          <Note>{t("两种角色权限相同，仅管理员可管理名单；名单只存于后端")}</Note>
        </>
      )}
      {drop ? (
        <AlertDialog
          open
          onOpenChange={(o) => !o && setDrop(null)}
          title={t("移除{name}？", { name: nameOf(drop), $key: true })}
          description={t("移除后其无法再使用服务台", { $key: true })}
          cancelLabel={t("取消")}
          actionLabel={t("移除")}
          danger
          onAction={() => void remove(drop)}
        />
      ) : null}
      {scan ? <Scan ask={scan} close={() => setScan(null)} lens={p.lens} now={p.now} t={t} /> : null}
    </>
  );
}
