-- v2 step 3: AI-drafted set-up suggestions (applied only by a person).
CREATE TABLE "AiSuggestion" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "proposal" JSONB NOT NULL,
    "reasoning" TEXT NOT NULL,
    "check" JSONB NOT NULL,
    "model" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decideNote" TEXT,
    CONSTRAINT "AiSuggestion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AiSuggestion_status_kind_idx" ON "AiSuggestion"("status", "kind");
