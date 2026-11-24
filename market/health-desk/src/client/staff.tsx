/* 授权使用者：只有管理员有入口。增＝扫对方服务台「无权限」页上的服务台码（90 秒内有效）再填名字，删＝先确认。名单只存在后端。 */
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Kit, T } from "./face.ts";
import type { Person, Staff } from "./lib/desk.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { Scan, type ScanAsk } from "./scan.tsx";
import { failText } from "./text.ts";

/** 后端验服务台码不过时说的话（协议 4 staff）：bad 不是服务台码或是本人的，clock 过期，auth 验不过；别的照常 */
function passText(t: T, code: string): string {
  switch (code) {
    case "bad":
      return t("此码不是服务台码");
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
  const [drop, setDrop] = useState<Person | null>(null);
  const [scan, setScan] = useState<ScanAsk | null>(null);
  /* 扫到的服务台码，等管理员填名字；90 秒内要交给后端 */
  const [naming, setNaming] = useState<{ code: string; name: string; err: string | null } | null>(null);
  /* 名单上是服务台账户号：显示管理员加人时填的名字，没有名字就显示账户号的前 8 位 */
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
      title: t("添加授权使用者"),
      hint: t("请对方打开健康服务台，出示服务台码"),
      async take(code) {
        if (!code.trim()) return t("无法读取");
        setNaming({ code: code.trim(), name: "", err: null });
        return true;
      },
    });
  const confirmAdd = async (): Promise<void> => {
    if (!naming) return;
    const name = naming.name.trim();
    if (!name) return setNaming({ ...naming, err: t("请填写名字") });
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
      <Header title={t("授权使用者")} back={k.home} t={t} />
      {!list ? (
        <Note>{t("正在读取…")}</Note>
      ) : (
        <>
          <Group title={t("管理员")}>
            {list.admins.map((u) => (
              <Row key={u.id} name={u.name || t("管理员")} />
            ))}
          </Group>
          <Group title={t("授权使用者")}>
            {list.staff.length ? (
              list.staff.map((u) => (
                <Row key={u.id} name={nameOf(u)}>
                  <Button variant="ghost" onClick={() => setDrop(u)}>
                    {t("移除")}
                  </Button>
                </Row>
              ))
            ) : (
              <Note>{t("暂无授权使用者")}</Note>
            )}
          </Group>
          {naming ? (
            <div className="dk-pad">
              <Input
                label={t("名字")}
                maxLength={40}
                value={naming.name}
                onChange={(e) => setNaming({ ...naming, name: e.target.value, err: null })}
              />
              {naming.err ? <Note>{naming.err}</Note> : null}
              <Button variant="primary" className="dk-block" onClick={() => void confirmAdd()}>
                {t("添加")}
              </Button>
              <Button variant="ghost" className="dk-block" onClick={() => setNaming(null)}>
                {t("取消")}
              </Button>
            </div>
          ) : (
            <div className="dk-pad">
              <Button variant="primary" className="dk-block" onClick={add}>
                {t("扫服务台码添加")}
              </Button>
            </div>
          )}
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
          onAction={() => void remove(drop.id)}
        />
      ) : null}
      {scan ? <Scan ask={scan} close={() => setScan(null)} lens={p.lens} now={p.now} t={t} /> : null}
    </>
  );
}
