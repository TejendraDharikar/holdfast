/** What the dashboard receives. Dates are ISO text, because JSON has no dates. */
import type { DeploymentState } from "@holdfast/core";

export interface TimelineEntry {
  state: DeploymentState;
  at: string;
  reason?: string;
}

export interface DeploymentView {
  id: string;
  appId: string;
  commitSha: string;
  state: DeploymentState;
  /** Nothing more will happen to it by itself: it is live, replaced or failed. */
  settled: boolean;
  timeline: TimelineEntry[];
  restoredDeploymentId?: string;
}

export interface AppView {
  id: string;
  name: string;
  repo: string;
  branch: string;
  /** False for apps from `pnpm deploy:local`, which only that command can deploy. */
  fromGitHub: boolean;
  url: string;
}

export interface IncidentSummary {
  id: string;
  appId: string;
  deploymentId: string;
  commitSha: string;
  outcome: "release_failed" | "rolled_back";
  reason: string;
  openedAt: string;
  restoredDeploymentId?: string;
}

export interface Overview {
  apps: (AppView & { live?: DeploymentView; latest?: DeploymentView })[];
  incidents: IncidentSummary[];
}

export interface AppPage {
  app: AppView;
  live?: DeploymentView;
  deployments: DeploymentView[];
  incidents: IncidentSummary[];
}

export interface DeploymentPage {
  app: AppView;
  deployment: DeploymentView;
  incident?: IncidentSummary & { logs: string };
}

export interface LogLineView {
  position: number;
  kind: "step" | "output";
  text: string;
  at: string;
}
