ALTER TABLE "PaymentAttempt"
  ADD COLUMN "idempotencyKey" TEXT,
  ADD COLUMN "providerRedirectUrl" TEXT;

UPDATE "PaymentAttempt"
SET "idempotencyKey" = 'legacy_' || "id";

ALTER TABLE "PaymentAttempt"
  ALTER COLUMN "idempotencyKey" SET NOT NULL;

CREATE UNIQUE INDEX "PaymentAttempt_idempotencyKey_key"
  ON "PaymentAttempt"("idempotencyKey");
