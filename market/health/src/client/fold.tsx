import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

export function Fold({
  title,
  icon,
  sub,
  note,
  open = false,
  lazy = false,
  children,
}: {
  title: ReactNode;
  icon?: ReactNode;
  sub?: ReactNode;
  note?: ReactNode;
  open?: boolean;
  lazy?: boolean;
  children: ReactNode;
}) {
  const [seen, setSeen] = useState(open || !lazy);
  const [start] = useState(open);
  return (
    <details className="h-unfold" open={start || undefined} onToggle={(e) => e.currentTarget.open && setSeen(true)}>
      <summary>
        {icon ? (
          <span className="h-ico" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <span className="h-unfold-t">
          {title}
          {sub ? <small>{sub}</small> : null}
        </span>
        {note ? <span className="h-unfold-n">{note}</span> : null}
        <ChevronDown aria-hidden="true" />
      </summary>
      {seen ? <div className="h-unfold-b">{children}</div> : null}
    </details>
  );
}
