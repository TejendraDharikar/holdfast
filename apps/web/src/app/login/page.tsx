import type { Metadata } from "next";
import { Mark } from "../../components/shell.tsx";
import { SignIn } from "./sign-in.tsx";

export const metadata: Metadata = { title: "Sign in" };

export default function Page() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center px-5 pb-24">
      <Mark className="size-9" />
      <h1 className="mt-4 mb-6 text-2xl font-semibold tracking-tight">Sign in to Holdfast</h1>
      <SignIn />
    </main>
  );
}
