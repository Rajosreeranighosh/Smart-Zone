ALTER TABLE "PaymentAttempt" ADD COLUMN "expiresAt" TIMESTAMP(3);

CREATE INDEX "PaymentAttempt_status_expiresAt_idx" ON "PaymentAttempt"("status", "expiresAt");
