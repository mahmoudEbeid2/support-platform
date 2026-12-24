import type { ReactNode } from "react";

export const AuthTitle = ({ title, children }: { title: string; children?: ReactNode }) => (
  <header className="space-y-1">
    <h1 className="type-title break-words">{title}</h1>
    {children && <div className="text-muted">{children}</div>}
  </header>
);
