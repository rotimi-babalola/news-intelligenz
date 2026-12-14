CREATE TABLE "reader_usage_days" (
    "day" TEXT NOT NULL,
    "questions_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reader_usage_days_pkey" PRIMARY KEY ("day")
);
