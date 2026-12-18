CREATE TABLE "login_rate_limits" (
    "key" TEXT NOT NULL,
    "window_started_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "blocked_until" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "login_rate_limits_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "login_rate_limits_blocked_until_idx" ON "login_rate_limits"("blocked_until");
