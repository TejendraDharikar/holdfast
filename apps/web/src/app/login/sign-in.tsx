"use client";

import { type FormEvent, useState } from "react";
import { change } from "../../lib/change.ts";

export function SignIn() {
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const password = new FormData(event.currentTarget).get("password");
    setSending(true);
    setError(undefined);
    const result = await change("POST", "session", { password });
    if (result.ok) return window.location.assign("/");
    setError(result.error);
    setSending(false);
  }

  return (
    <form onSubmit={submit}>
      <label htmlFor="password" className="font-medium">
        Password
      </label>
      <input
        id="password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        autoFocus
        aria-describedby="password-help"
        className="mt-1.5 w-full rounded-md border border-line bg-surface px-3 py-2"
      />
      <p id="password-help" role={error ? "alert" : undefined} className={`mt-1.5 text-sm ${error ? "text-bad" : "text-muted"}`}>
        {error ?? "It's DASHBOARD_PASSWORD in Holdfast's .env file."}
      </p>
      <button disabled={sending} className="mt-5 w-full rounded-md bg-accent px-4 py-2 font-medium text-on-accent hover:opacity-90 disabled:opacity-50">
        {sending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
