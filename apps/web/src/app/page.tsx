import type { Overview } from "@holdfast/api/types";
import Link from "next/link";
import { Incidents } from "../components/incidents.tsx";
import { Refresh } from "../components/refresh.tsx";
import { Card, Empty, Section, Shell } from "../components/shell.tsx";
import { Commit, State } from "../components/state.tsx";
import { Ago } from "../components/times.tsx";
import { readApi } from "../lib/api.ts";

export default async function OverviewPage() {
  const { apps, incidents } = await readApi<Overview>("overview");
  return (
    <Shell>
      <Refresh />
      <h1 className="mt-6 mb-5 text-2xl font-semibold tracking-tight">Apps</h1>
      {apps.length === 0 ? (
        <Empty>
          No apps yet. Add one with <code className="font-mono text-sm">pnpm app:add owner/repo</code>
        </Empty>
      ) : (
        <Card>
          {apps.map((app) => (
            <Link
              key={app.id}
              href={`/apps/${encodeURIComponent(app.id)}`}
              className="grid items-center gap-x-6 gap-y-1 px-5 py-4 hover:bg-sunken/50 sm:grid-cols-[1fr_15rem_9rem]"
            >
              <span className="min-w-0">
                <span className="block font-medium">{app.name}</span>
                <span className="block truncate text-sm text-muted">
                  {app.repo} · {app.branch}
                </span>
              </span>
              <span className="text-sm text-muted">
                {app.live ? (
                  <>
                    Holding <Commit sha={app.live.commitSha} />, <Ago at={app.live.timeline.at(-1)!.at} />
                  </>
                ) : (
                  "Offline"
                )}
              </span>
              {app.latest ? (
                <span>
                  <span className="block text-sm text-muted">Last release</span>
                  <State state={app.latest.state} />
                </span>
              ) : (
                <span className="text-muted">Never deployed</span>
              )}
            </Link>
          ))}
        </Card>
      )}
      <Section title="Recent incidents">
        {incidents.length === 0 ? (
          <Empty>No release has failed yet.</Empty>
        ) : (
          <Incidents incidents={incidents} showApp />
        )}
      </Section>
    </Shell>
  );
}
