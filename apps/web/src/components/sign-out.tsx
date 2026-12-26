"use client";

import { change } from "../lib/change.ts";

export function SignOut() {
  return (
    <button
      className="text-sm text-muted hover:text-ink"
      onClick={async () => {
        await change("DELETE", "session");
        window.location.assign("/login");
      }}
    >
      Sign out
    </button>
  );
}
