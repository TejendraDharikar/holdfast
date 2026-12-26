import type { DeploymentPage } from "@holdfast/api/types";
import type { Metadata } from "next";
import { LiveRelease } from "../../../components/live-release.tsx";
import { Shell } from "../../../components/shell.tsx";
import { Ago } from "../../../components/times.tsx";
import { readApi } from "../../../lib/api.ts";

export const metadata: Metadata = { title: "Release" };

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const page = await readApi<DeploymentPage>(`deployments/${(await params).id}`);
  const { app, deployment, incident } = page;
  const sha = deployment.commitSha;
  return (
    <Shell back={{ href: `/apps/${encodeURIComponent(app.id)}`, label: app.name }}>
      <h1 className="mt-6 text-2xl font-semibold tracking-tight">
        Release of <span className="font-mono font-medium">{sha.slice(0, 7)}</span>
      </h1>
      <p className="text-muted">
        {app.name}, <Ago at={deployment.timeline[0]!.at} />
        {app.fromGitHub && (
          <>
            {" · "}
            <a className="text-accent underline" href={`https://github.com/${app.repo}/commit/${sha}`} target="_blank" rel="noreferrer">
              View commit
            </a>
          </>
        )}
      </p>
      <LiveRelease key={deployment.id} page={page} />
      {incident && (
        <section className="mt-10">
          <h2 className="mb-1 font-semibold">What the app printed before it failed</h2>
          <p className="mb-3 text-sm text-muted">Saved with the incident. Known secrets are hidden.</p>
          <pre className="max-h-96 overflow-auto rounded-lg border border-line bg-sunken px-4 py-3 font-mono text-[13px] leading-5 break-words whitespace-pre-wrap">
            {incident.logs.trim() || "Nothing"}
          </pre>
        </section>
      )}
    </Shell>
  );
}
