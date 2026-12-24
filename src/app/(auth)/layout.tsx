export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="space-y-6 rounded-card border border-line bg-surface-1 p-6">{children}</div>
    </main>
  );
}
