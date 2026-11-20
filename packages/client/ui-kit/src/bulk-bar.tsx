/* 批量操作栏：列表里勾了东西才出现，贴在屏幕底部，列表滚到哪都在，勾最下面一行也不用滚回顶上。
   label 是「已选 3 人」这样的一句，children 是几个 Button，onClear 是「取消选择」；extra 放一句补充（比如「选中这一格全部 150 人」的链接） */
import type { ReactNode } from "react";
import { Button } from "./button.tsx";
import "@pol/ui-theme/tokens.css";
import "./bulk-bar.css";

export type BulkBarProps = {
  label: ReactNode;
  children?: ReactNode;
  extra?: ReactNode;
  onClear: () => void;
  clearLabel: string;
};

export function BulkBar({ label, children, extra, onClear, clearLabel }: BulkBarProps) {
  return (
    <div className="ui-bulk" role="toolbar" aria-label={typeof label === "string" ? label : undefined}>
      <span className="ui-bulk-label">{label}</span>
      {extra ? <span className="ui-bulk-extra">{extra}</span> : null}
      <span className="ui-bulk-acts">{children}</span>
      <Button variant="ghost" onClick={onClear}>
        {clearLabel}
      </Button>
    </div>
  );
}
