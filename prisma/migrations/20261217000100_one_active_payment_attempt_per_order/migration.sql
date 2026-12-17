-- An order may have at most one checkout attempt that is still being created or pending.
-- This partial unique index is the concurrency-safe source of truth; the application-level
-- pre-check remains a user-friendly fast path but cannot enforce this invariant by itself.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "PaymentAttempt"
    WHERE "status" IN ('CREATED', 'PENDING')
    GROUP BY "orderId"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce one active payment attempt per order: duplicate active attempts exist. Reconcile them before applying this migration.';
  END IF;
END $$;

CREATE UNIQUE INDEX "PaymentAttempt_one_active_per_order_idx"
ON "PaymentAttempt" ("orderId")
WHERE "status" IN ('CREATED', 'PENDING');
