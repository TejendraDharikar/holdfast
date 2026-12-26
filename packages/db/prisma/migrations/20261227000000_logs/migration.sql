-- CreateEnum
CREATE TYPE "LogKind" AS ENUM ('step', 'output');

-- CreateTable
CREATE TABLE "LogLine" (
    "deploymentId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "LogKind" NOT NULL,
    "text" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LogLine_pkey" PRIMARY KEY ("deploymentId","position")
);

-- AddForeignKey
ALTER TABLE "LogLine" ADD CONSTRAINT "LogLine_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "Deployment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: existing deployments get the time of their first event.
ALTER TABLE "Deployment" ADD COLUMN "queuedAt" TIMESTAMPTZ(3);
UPDATE "Deployment" SET "queuedAt" = "DeploymentEvent"."at"
  FROM "DeploymentEvent"
  WHERE "DeploymentEvent"."deploymentId" = "Deployment"."id" AND "DeploymentEvent"."position" = 0;
ALTER TABLE "Deployment" ALTER COLUMN "queuedAt" SET NOT NULL;

-- DropIndex
DROP INDEX "Deployment_appId_idx";

-- CreateIndex
CREATE INDEX "Deployment_appId_queuedAt_idx" ON "Deployment"("appId", "queuedAt");
