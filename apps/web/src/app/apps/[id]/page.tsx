import type { AppPage } from "@holdfast/api/types";
import type { Metadata } from "next";
import Link from "next/link";
import { DeployAgain } from "../../../components/deploy-again.tsx";
import { Incidents } from "../../../components/incidents.tsx";
import { Refresh } from "../../../components/refresh.tsx";
import { Card, Empty, Section, Shell } from "../../../components/shell.tsx";
import { Commit, State } from "../../../components/state.tsx";
import { Ago, Duration } from "../../../components/times.tsx";
import { readApi } from "../../../lib/api.ts";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: decodeURIComponent((await params).id) };
}

export default async function Page({ params }: Props) {
  const { app, live, deployments, incidents } = await readApi<AppPage>(`apps/${(await params).id}`);
  return (
    <Shell back={{ href: "/", label: "Apps" }}>
      <Refresh />
      <div className="mt-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{app.name}</h1>
          <p className="text-muted">
            {app.repo} · {app.branch}
          </p>
          {live ? (
            <p className="mt-2">
              Holding <Commit sha={live.commitSha} /> at{" "}
              <a href={app.url} target="_blank" rel="noreferrer" className="break-all text-accent underline">
                {app.url.replace(/^https?:\/\//, "")}
              </a>
            </p>
          ) : (
            <p className="mt-2 text-muted">No version is live, so the app is offline.</p>
          )}
        </div>
        {app.fromGitHub && (
          <DeployAgain appId={app.id} branch={app.branch} disabled={deployments.length === 0} />
        )}
      </div>

      <Section title="Releases">
        {deployments.length === 0 ? (
          <Empty>Nothing yet. Push a commit to {app.branch} to deploy it.</Empty>
        ) : (
          <Card>
            {deployments.map(({ id, state, commitSha, settled, timeline }) => (
              <Link
                key={id}
                href={`/deployments/${id}`}
                className="grid grid-cols-[1fr_auto] items-baseline gap-x-6 px-5 py-3 hover:bg-sunken/50 sm:grid-cols-[9rem_1fr_7rem_6rem]"
              >
                <State state={state} />
                <Commit sha={commitSha} />
                <span className="text-sm text-muted">
                  <span className="sr-only">Took </span>
                  <Duration from={timeline[0]!.at} to={settled ? endOfRelease(timeline) : undefined} />
                </span>
                <span className="text-right text-sm text-muted">
                  <Ago at={timeline[0]!.at} />
                </span>
              </Link>
            ))}
          </Card>
        )}
      </Section>

      <Section title="Incidents">
        {incidents.length === 0 ? <Empty>No release of this app has failed.</Empty> : <Incidents incidents={incidents} />}
      </Section>
    </Shell>
  );
}

/** Being replaced later isn't part of the release, so the time stops at "live". */
function endOfRelease(timeline: AppPage["deployments"][number]["timeline"]): string {
  return (timeline.find((entry) => entry.state === "live") ?? timeline.at(-1)!).at;
}
