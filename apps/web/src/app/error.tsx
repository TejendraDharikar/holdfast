"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto max-w-sm px-5 py-32 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">Can't reach the API</h1>
      <p className="mt-2 text-muted">
        Check that <code className="font-mono text-sm">pnpm api</code> is running. Your apps are not affected.
      </p>
      <button onClick={reset} className="mt-5 rounded-md bg-accent px-4 py-2 font-medium text-on-accent">
        Try again
      </button>
    </main>
  );
}
