-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "DeploymentState" AS ENUM ('queued', 'building', 'starting', 'checking', 'watching', 'live', 'superseded', 'build_failed', 'release_failed', 'rolled_back');

-- CreateEnum
CREATE TYPE "IncidentOutcome" AS ENUM ('release_failed', 'rolled_back');

-- CreateTable
CREATE TABLE "App" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "dockerfilePath" TEXT NOT NULL,
    "containerPort" INTEGER NOT NULL,
    "healthPath" TEXT NOT NULL,
    "envFile" TEXT,

    CONSTRAINT "App_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Deployment" (
    "id" UUID NOT NULL,
    "appId" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "state" "DeploymentState" NOT NULL,
    "restoredDeploymentId" UUID,

    CONSTRAINT "Deployment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeploymentEvent" (
    "deploymentId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "state" "DeploymentState" NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "reason" TEXT,

    CONSTRAINT "DeploymentEvent_pkey" PRIMARY KEY ("deploymentId","position")
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" UUID NOT NULL,
    "appId" TEXT NOT NULL,
    "deploymentId" UUID NOT NULL,
    "commitSha" TEXT NOT NULL,
    "outcome" "IncidentOutcome" NOT NULL,
    "reason" TEXT NOT NULL,
    "logs" TEXT NOT NULL,
    "timeline" JSONB NOT NULL,
    "restoredDeploymentId" UUID,
    "openedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "App_name_key" ON "App"("name");

-- CreateIndex
CREATE INDEX "Deployment_appId_idx" ON "Deployment"("appId");

-- CreateIndex
CREATE UNIQUE INDEX "Incident_deploymentId_key" ON "Incident"("deploymentId");

-- CreateIndex
CREATE INDEX "Incident_appId_openedAt_idx" ON "Incident"("appId", "openedAt");

-- AddForeignKey
ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeploymentEvent" ADD CONSTRAINT "DeploymentEvent_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_appId_fkey" FOREIGN KEY ("appId") REFERENCES "App"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Written by hand: Prisma's schema can't express an index that covers only some rows.
-- A bug or a second worker gets an error here instead of creating two live versions.
CREATE UNIQUE INDEX "one_live_deployment_per_app" ON "Deployment" ("appId")
  WHERE "state" = 'live';
CREATE UNIQUE INDEX "one_deployment_in_progress_per_app" ON "Deployment" ("appId")
  WHERE "state" IN ('building', 'starting', 'checking', 'watching');
