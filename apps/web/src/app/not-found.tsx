import Link from "next/link";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-sm px-5 py-32 text-center">
      <h1 className="text-2xl font-semibold tracking-tight">Nothing here</h1>
      <p className="mt-2 text-muted">This app or release doesn't exist.</p>
      <Link href="/" className="mt-5 inline-block text-accent underline">
        See all apps
      </Link>
    </main>
  );
}
