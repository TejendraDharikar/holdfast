import type { DeploymentState } from "@holdfast/core";

const LOOKS: Record<DeploymentState, { label: string; color: string; busy?: boolean }> = {
  queued: { label: "Queued", color: "text-muted", busy: true },
  building: { label: "Building", color: "text-busy", busy: true },
  starting: { label: "Starting", color: "text-busy", busy: true },
  checking: { label: "Checking", color: "text-busy", busy: true },
  watching: { label: "Watching", color: "text-busy", busy: true },
  live: { label: "Live", color: "text-good" },
  superseded: { label: "Replaced", color: "text-muted" },
  build_failed: { label: "Build failed", color: "text-bad" },
  release_failed: { label: "Release failed", color: "text-bad" },
  rolled_back: { label: "Rolled back", color: "text-bad" },
};

export function State({ state }: { state: DeploymentState }) {
  const { label, color, busy } = LOOKS[state];
  return (
    <span className={`inline-flex items-center gap-2 font-medium whitespace-nowrap ${color}`}>
      <span className={`size-2 rounded-full bg-current ${busy ? "breathe" : ""}`} aria-hidden />
      {label}
    </span>
  );
}

export function Commit({ sha }: { sha: string }) {
  return <span className="font-mono text-sm">{sha.slice(0, 7)}</span>;
}
