import { BrandPanel, Logo } from "./brand-panel";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh grid-cols-1 lg:grid-cols-2">
      <BrandPanel />
      <main className="mx-auto flex w-full max-w-sm flex-col justify-center gap-6 px-4 py-8">
        <div className="flex justify-center lg:hidden"><Logo /></div>
        <div className="space-y-6 rounded-card border border-line bg-surface-1 p-6">{children}</div>
      </main>
    </div>
  );
}
