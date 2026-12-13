-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "waw";

-- CreateTable
CREATE TABLE "waw"."waw_llm_providers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "presetId" TEXT,
    "baseUrl" TEXT NOT NULL,
    "apiKey" TEXT,
    "wireFormat" TEXT NOT NULL,
    "authStrategy" TEXT NOT NULL,
    "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.2,
    "websiteUrl" TEXT,
    "category" TEXT,
    "dsmlCompat" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_llm_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_llm_models" (
    "id" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "label" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "capabilities" JSONB,
    "contextTokens" INTEGER NOT NULL DEFAULT 500000,
    "compressThresholdTokens" INTEGER NOT NULL DEFAULT 200000,
    "maxOutputTokens" INTEGER NOT NULL DEFAULT 65536,
    "reasoningEnabled" BOOLEAN NOT NULL DEFAULT true,
    "reasoningDialect" TEXT NOT NULL DEFAULT 'auto',
    "supportedReasoningEfforts" TEXT[] DEFAULT ARRAY['off', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']::TEXT[],
    "defaultReasoningEffort" TEXT NOT NULL DEFAULT 'medium',
    "reasoningEffortMap" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_llm_models_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_llm_hub_settings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "activeModelId" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_llm_hub_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_workspace_settings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "workspaceRoot" TEXT NOT NULL,
    "shellPolicy" JSONB NOT NULL,
    "shellProxy" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_workspace_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_workspace_projects" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "primaryRoot" TEXT NOT NULL,
    "extraRoots" JSONB NOT NULL DEFAULT '[]',
    "remoteTargetId" TEXT,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_workspace_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_sessions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "activeModelId" TEXT,
    "reasoningEffort" TEXT,
    "gitBranch" TEXT,
    "gitRemote" TEXT,
    "boundWorkflowTemplateId" TEXT,
    "remoteTargetId" TEXT,
    "workspaceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_session_memory" (
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "llmMessages" JSONB NOT NULL DEFAULT '[]',
    "uiMessages" JSONB NOT NULL DEFAULT '[]',
    "checkpoint" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_session_memory_pkey" PRIMARY KEY ("sessionId")
);

-- CreateTable
CREATE TABLE "waw"."waw_session_runs" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "contextTokensUsed" INTEGER,
    "contextLimit" INTEGER,
    "compressed" BOOLEAN NOT NULL DEFAULT false,
    "outcome" TEXT,

    CONSTRAINT "waw_session_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_workflow_runs" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sandboxMode" TEXT NOT NULL,
    "promptJson" JSONB NOT NULL,
    "resources" JSONB,
    "resultJson" JSONB,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "waw_workflow_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_workflow_templates" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "promptJson" JSONB NOT NULL,
    "resources" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_workflow_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_remote_targets" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "host" TEXT,
    "port" INTEGER,
    "user" TEXT,
    "auth" JSONB NOT NULL,
    "remoteWorkspaceRoot" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_remote_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_plugin_hub_entries" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "config" JSONB NOT NULL,
    "installedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_plugin_hub_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_plugin_slot_settings" (
    "id" TEXT NOT NULL DEFAULT 'global',
    "queue" JSONB NOT NULL DEFAULT '[]',
    "usage" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_plugin_slot_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waw"."waw_e2b_sandbox_history" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "apiUrl" TEXT,
    "sandboxUrl" TEXT,
    "apiKey" TEXT,
    "domain" TEXT,
    "template" TEXT,
    "debug" BOOLEAN NOT NULL DEFAULT false,
    "sandboxId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "waw_e2b_sandbox_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "waw_llm_models_providerId_modelId_key" ON "waw"."waw_llm_models"("providerId", "modelId");

-- CreateIndex
CREATE INDEX "waw_workspace_projects_userId_updatedAt_idx" ON "waw"."waw_workspace_projects"("userId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_sessions_userId_updatedAt_idx" ON "waw"."waw_sessions"("userId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_sessions_workspaceId_updatedAt_idx" ON "waw"."waw_sessions"("workspaceId", "updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "waw_session_runs_requestId_key" ON "waw"."waw_session_runs"("requestId");

-- CreateIndex
CREATE INDEX "waw_session_runs_sessionId_startedAt_idx" ON "waw"."waw_session_runs"("sessionId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_workflow_runs_sessionId_startedAt_idx" ON "waw"."waw_workflow_runs"("sessionId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_workflow_runs_userId_startedAt_idx" ON "waw"."waw_workflow_runs"("userId", "startedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_workflow_templates_userId_updatedAt_idx" ON "waw"."waw_workflow_templates"("userId", "updatedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_remote_targets_updatedAt_idx" ON "waw"."waw_remote_targets"("updatedAt" DESC);

-- CreateIndex
CREATE INDEX "waw_plugin_hub_entries_updatedAt_idx" ON "waw"."waw_plugin_hub_entries"("updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "waw_plugin_hub_entries_name_key" ON "waw"."waw_plugin_hub_entries"("name");

-- CreateIndex
CREATE INDEX "waw_e2b_sandbox_history_updatedAt_idx" ON "waw"."waw_e2b_sandbox_history"("updatedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "waw_e2b_sandbox_history_sandboxId_key" ON "waw"."waw_e2b_sandbox_history"("sandboxId");

-- AddForeignKey
ALTER TABLE "waw"."waw_llm_models" ADD CONSTRAINT "waw_llm_models_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "waw"."waw_llm_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waw"."waw_sessions" ADD CONSTRAINT "waw_sessions_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "waw"."waw_workspace_projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waw"."waw_session_memory" ADD CONSTRAINT "waw_session_memory_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "waw"."waw_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waw"."waw_session_runs" ADD CONSTRAINT "waw_session_runs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "waw"."waw_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waw"."waw_workflow_runs" ADD CONSTRAINT "waw_workflow_runs_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "waw"."waw_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

