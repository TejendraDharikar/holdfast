"use client";

import type { DeploymentPage, DeploymentView, LogLineView } from "@holdfast/api/types";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { memo, useEffect, useRef, useState } from "react";
import { State } from "./state.tsx";
import { Track } from "./track.tsx";

type Connection = "open" | "waiting" | "ended" | "lost";

/** A release as it happens. After a dropped connection the browser continues by itself. */
export function LiveRelease({ page }: { page: DeploymentPage }) {
  const router = useRouter();
  const [deployment, setDeployment] = useState(page.deployment);
  const [batches, setBatches] = useState<LogLineView[][]>([]);
  const [connection, setConnection] = useState<Connection>("waiting");
  const { id } = page.deployment;
  const settledAtFirst = useRef(page.deployment.settled);

  useEffect(() => {
    setBatches([]);
    let lastPosition = -1;
    const source = new EventSource(`/api/deployments/${id}/stream`);
    source.onopen = () => setConnection("open");
    source.onerror = () =>
      setConnection(source.readyState === EventSource.CLOSED ? "lost" : "waiting");
    source.addEventListener("deployment", (event) => {
      const update = JSON.parse(event.data) as DeploymentView;
      setDeployment(update);
      // The incident is only part of the page itself.
      if (update.settled && !settledAtFirst.current) router.refresh();
    });
    source.addEventListener("lines", (event) => {
      const lines = (JSON.parse(event.data) as LogLineView[]).filter((l) => l.position > lastPosition);
      if (lines.length === 0) return;
      lastPosition = lines.at(-1)!.position;
      setBatches((earlier) => [...earlier, lines]);
    });
    source.addEventListener("end", () => {
      source.close();
      setConnection("ended");
    });
    return () => source.close();
  }, [id, router]);

  const failure = deployment.timeline.at(-1)?.reason;
  return (
    <>
      <div className="mt-6 rounded-lg border border-line bg-surface p-5">
        <div className="mb-5 text-lg">
          <State state={deployment.state} />
        </div>
        <Track timeline={deployment.timeline} />
        {failure !== undefined && (
          <div className="mt-6 border-t border-line pt-4">
            <p className="font-medium break-words text-bad">{failure}</p>
            <p className="mt-1 text-muted">
              {deployment.restoredDeploymentId ? (
                <>
                  Traffic went back to{" "}
                  <Link className="text-accent underline" href={`/deployments/${deployment.restoredDeploymentId}`}>
                    the last good version
                  </Link>
                  .
                </>
              ) : deployment.timeline.some((entry) => entry.state === "watching") ? (
                "There was no older version to go back to, so the app is offline."
              ) : (
                "This version was never released, so visitors didn't notice."
              )}
            </p>
          </div>
        )}
      </div>
      <Logs batches={batches} connection={connection} />
    </>
  );
}

function Logs({ batches, connection }: { batches: LogLineView[][]; connection: Connection }) {
  const box = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);

  useEffect(() => {
    if (following) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [batches, following]);

  return (
    <section className="mt-10">
      <div className="mb-3 flex items-baseline gap-3">
        <h2 className="font-semibold">Log</h2>
        <p role="status" className={`text-sm ${connection === "lost" ? "text-bad" : "text-muted"}`}>
          {connection === "waiting" && "Connecting…"}
          {connection === "open" && "Streaming"}
          {connection === "lost" && "Connection lost. Reload the page to continue"}
        </p>
        {!following && (
          <button className="ml-auto text-sm font-medium text-accent" onClick={() => setFollowing(true)}>
            Jump to the newest line
          </button>
        )}
      </div>
      <div
        ref={box}
        tabIndex={0}
        aria-label="Log lines"
        // Scrolling up to read something stops the log from jumping away.
        onScroll={({ currentTarget: el }) =>
          setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 40)
        }
        className="h-[28rem] overflow-auto rounded-lg border border-line bg-sunken py-3 font-mono text-[13px] leading-5"
      >
        {batches.length === 0 ? (
          <p className="px-4 text-muted">
            {connection === "ended" ? "Nothing was logged for this release." : "Waiting for the first line…"}
          </p>
        ) : (
          batches.map((lines) => <Batch key={lines[0]!.position} lines={lines} />)
        )}
      </div>
    </section>
  );
}

/** Never changes once shown, so thousands of older lines aren't drawn again for each new one. */
const Batch = memo(function Batch({ lines }: { lines: LogLineView[] }) {
  return lines.map((line) => (
    <div
      key={line.position}
      className={`px-4 break-words whitespace-pre-wrap ${line.kind === "step" ? "my-1 font-medium text-accent" : ""}`}
    >
      {line.kind === "step" ? `▸ ${line.text}` : line.text || "\u00a0"}
    </div>
  ));
});
