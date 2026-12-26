import Link from "next/link";
import type { ReactNode } from "react";
import { SignOut } from "./sign-out.tsx";

/** The frame around every signed-in page. */
export function Shell({ back, children }: { back?: { href: string; label: string }; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-5xl px-5 pb-20">
      <header className="flex items-center gap-4 py-5">
        <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
          <Mark />
          Holdfast
        </Link>
        {back && (
          <Link href={back.href} className="truncate text-muted hover:text-ink">
            <span aria-hidden>← </span>
            {back.label}
          </Link>
        )}
        <div className="ml-auto">
          <SignOut />
        </div>
      </header>
      <main>{children}</main>
    </div>
  );
}

/** A cleat with a rope around it: the thing that keeps a boat where it is. */
export function Mark({ className = "size-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`${className} text-accent`} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <path d="M3 8h18M9 8v9M15 8v9M5.5 19.5h13" />
      <path d="m7 15 10-4" strokeWidth="1.8" />
    </svg>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="mb-3 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line rounded-lg border border-line bg-surface">{children}</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-line px-5 py-8 text-center text-muted">{children}</p>;
}
