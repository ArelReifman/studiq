export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-canvas px-4 py-10">
      {/* Two soft colour glows behind the card; decorative only. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -end-40 -top-40 h-[34rem] w-[34rem] rounded-full bg-sky-300/40 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-48 -start-40 h-[34rem] w-[34rem] rounded-full bg-brand-300/40 blur-3xl"
      />
      <div className="relative w-full max-w-md">{children}</div>
    </main>
  );
}
