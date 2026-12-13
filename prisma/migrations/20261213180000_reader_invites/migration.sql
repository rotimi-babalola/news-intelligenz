CREATE TABLE "reader_invites" (
    "id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "verifier" TEXT NOT NULL,
    "daily_limit" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "last_used_at" TIMESTAMPTZ(6),
    "window_started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requests_in_window" INTEGER NOT NULL DEFAULT 0,
    "usage_day" TEXT NOT NULL DEFAULT '1970-01-01',
    "questions_today" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "reader_invites_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "reader_invites_verifier_key" ON "reader_invites"("verifier");
