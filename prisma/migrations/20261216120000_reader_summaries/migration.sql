CREATE TABLE "reader_summaries" (
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reader_summaries_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "reader_summaries_kind_language_idx" ON "reader_summaries"("kind", "language");
