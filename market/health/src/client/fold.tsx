import { ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

export function Fold({
  title,
  note,
  open = false,
  lazy = false,
  children,
}: {
  title: string;
  note?: ReactNode;
  open?: boolean;
  lazy?: boolean;
  children: ReactNode;
}) {
  const [seen, setSeen] = useState(open || !lazy);
  return (
    <details className="h-more" open={open || undefined} onToggle={(e) => e.currentTarget.open && setSeen(true)}>
      <summary>
        <span className="h-more-t">{title}</span>
        {note ? <span className="h-more-n">{note}</span> : null}
        <ChevronDown aria-hidden="true" />
      </summary>
      {seen ? <div className="h-more-b">{children}</div> : null}
    </details>
  );
}
