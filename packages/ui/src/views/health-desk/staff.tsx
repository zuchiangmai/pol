/* 授权使用者：只有管理员有入口。增＝扫护照码（要新鲜，P17），删＝先确认。名单只存在后端。 */
import { useEffect, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { AlertDialog } from "../../v02/ui/alert-dialog.tsx";
import { Button } from "../../v02/ui/button.tsx";
import type { Ctx } from "./ctx.ts";
import type { Staff } from "./lib/health/desk/desk.ts";
import { staffFromPass } from "./lib/health/desk/pass.ts";
import { Group, Header, Note, Row } from "./parts.tsx";
import { scanOnce } from "./scan.ts";
import { failText } from "./text.ts";

const t = domain("health-desk");

function passText(code: string): string {
  switch (code) {
    case "kind":
      return t("此码不是护照码");
    case "read":
      return t("无法读取");
    case "stale":
      return t("此码已过期，请对方刷新后再扫");
    case "self":
      return t("此码为你本人的码");
    default:
      return t("码中的记录未通过验证");
  }
}

export function StaffScreen({ c }: { c: Ctx }) {
  const [list, setList] = useState<Staff | null>(null);
  const [drop, setDrop] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2, reads the list once for each desk
  useEffect(() => {
    let dead = false;
    void c.desk.staff().then((r) => {
      if (dead) return;
      if (r.ok) setList(r.body);
      else c.fail(r.code);
    });
    return () => {
      dead = true;
    };
  }, [c.desk]);
  const nameOf = (uid: string) => c.os.name(uid, uid.slice(0, 8));
  const add = () =>
    scanOnce(c.os, t("添加授权使用者"), t("请对方出示护照码"), async (code) => {
      const p = await staffFromPass(c.os, code, c.now());
      if (!p.ok) return passText(p.code);
      const r = await c.act(`staff+${p.uid}`, (o) => c.desk.staffAdd(p.uid, o));
      if (!r.ok) return failText(r.code);
      setList(r.body);
      return true;
    });
  const remove = async (uid: string) => {
    const r = await c.act(`staff-${uid}`, (o) => c.desk.staffRemove(uid, o));
    if (!r.ok) return c.fail(r.code);
    setList(r.body);
  };
  return (
    <>
      <Header title={t("授权使用者")} back={c.home} />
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
          {/* pol: the list is desk/staff records a coordinator signs to the city; no backend is named */}
          <Note>{t("两种角色权限相同，仅管理员可管理名单")}</Note>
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
    </>
  );
}
