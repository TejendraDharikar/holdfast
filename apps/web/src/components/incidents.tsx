import type { IncidentSummary } from "@holdfast/api/types";
import Link from "next/link";
import { Card } from "./shell.tsx";
import { Commit, State } from "./state.tsx";
import { Ago } from "./times.tsx";

export function Incidents({ incidents, showApp = false }: { incidents: IncidentSummary[]; showApp?: boolean }) {
  return (
    <Card>
      {incidents.map((incident) => (
        <Link
          key={incident.id}
          href={`/deployments/${incident.deploymentId}`}
          className="grid items-baseline gap-x-6 gap-y-1 px-5 py-3.5 hover:bg-sunken/50 sm:grid-cols-[9rem_1fr_auto]"
        >
          <State state={incident.outcome} />
          <span className="min-w-0 break-words">
            {showApp && <span className="font-medium">{incident.appId}: </span>}
            {incident.reason}
          </span>
          <span className="flex gap-3 text-sm text-muted">
            <Commit sha={incident.commitSha} />
            <Ago at={incident.openedAt} />
          </span>
        </Link>
      ))}
    </Card>
  );
}
