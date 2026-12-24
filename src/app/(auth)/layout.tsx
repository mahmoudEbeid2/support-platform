export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-4 py-8">
      <div className="flex items-center justify-center gap-2">
        <span aria-hidden className="type-heading flex size-9 items-center justify-center rounded-control bg-brand text-on-brand">S</span>
        <span className="type-title">Support</span>
      </div>
      <div className="space-y-6 rounded-card border border-line bg-surface-1 p-6">{children}</div>
    </main>
  );
}
