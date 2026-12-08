-- Serves operation-filtered claims (e.g. process_document behind thousands of
-- pending embed_document jobs) in index order without scanning or sorting
-- unrelated ready operations. Partial so settled history never enters the index.
CREATE INDEX IF NOT EXISTS "processing_jobs_claim_op_idx"
ON "processing_jobs" ("operation", "priority" DESC, "next_attempt_at", "created_at")
WHERE "status" IN ('pending', 'retrying');
