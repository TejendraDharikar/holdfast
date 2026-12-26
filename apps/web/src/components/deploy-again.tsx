"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { change } from "../lib/change.ts";

export function DeployAgain({ appId, branch, disabled }: { appId: string; branch: string; disabled: boolean }) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <button
        disabled={disabled || sending}
        title={`Builds the newest commit on ${branch} and releases it`}
        className="rounded-md bg-accent px-4 py-2 font-medium text-on-accent hover:opacity-90 disabled:opacity-50"
        onClick={async () => {
          setSending(true);
          setError(undefined);
          const result = await change("POST", `apps/${encodeURIComponent(appId)}/deployments`);
          if (result.ok) router.push(`/deployments/${(result.data as { id: string }).id}`);
          else {
            setError(result.error);
            setSending(false);
          }
        }}
      >
        {sending ? "Queueing…" : "Deploy again"}
      </button>
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </div>
  );
}
