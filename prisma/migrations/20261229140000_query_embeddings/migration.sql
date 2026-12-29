CREATE TABLE "query_embeddings" (
    "key" TEXT NOT NULL,
    "embedding" public.vector(1024) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "query_embeddings_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "query_embeddings_created_at_idx" ON "query_embeddings"("created_at");
