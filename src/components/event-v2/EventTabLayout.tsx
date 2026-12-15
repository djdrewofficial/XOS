import type { ReactNode } from "react";

/**
 * Shared event page v2 tab shell: main column + optional right sidebar,
 * matching Overview (`lg:grid-cols-[minmax(0,1fr)_20rem]`).
 */
export default function EventTabLayout({
  children,
  sidebar,
}: {
  children: ReactNode;
  sidebar?: ReactNode;
}) {
  if (!sidebar) {
    return <div className="min-w-0 space-y-5">{children}</div>;
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-5">{children}</div>
      <aside className="min-w-0 space-y-4">{sidebar}</aside>
    </div>
  );
}
