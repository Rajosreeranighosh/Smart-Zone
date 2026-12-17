# Repository integration review — 2026-12-17

## Verified branch topology

The repository currently has three development branches:

- `main` — default branch and current baseline.
- `feature/storefront-foundation` — 147 commits ahead of `main`.
- `feature/payment-foundation` — 212 commits ahead of `main`, and 65 commits ahead of `feature/storefront-foundation`.

The comparison results show that the payment branch contains the storefront branch's complete history and adds the payment foundation. Both feature branches share the current `main` commit as their merge base.

## Pull request implications

- PR #1 proposes `feature/storefront-foundation` into `main`.
- PR #2 proposes `feature/payment-foundation` into `main`.
- Both PRs remain open and marked draft at the time of this review.
- Because the payment branch is 65 commits ahead of the storefront branch with no commits behind, PR #2 is the superset integration candidate. Do not merge PR #1 separately after PR #2 is integrated; reassess or close PR #1 after the superset PR is integrated.

## CI verification

The `SMART ZONE CI` workflow is active. Successful runs were verified:

- PR #2 head `808d44d79743f5d2101514671e8f67b568b63b65`: pull-request run #334 succeeded.
- The same payment branch commit: push run #335 succeeded.
- `feature/stabilization-ci` commit `8450796cf8ef7224fd2392180edfbce5b0d2fb9c`: run #336 succeeded.
- `feature/stabilization-ci` commit `70f8b0a100a05d771f898e01aace7d6d9a20653a`: run #337 succeeded.

The latest verified job completed all steps successfully: PostgreSQL service startup, dependency installation, Prisma schema validation and client generation, fresh-database migrations and migration status, TypeScript typecheck, tests, lint, and production build.

This is strong CI evidence for the tested commit. It is not a substitute for production-provider testing or a security review.

## Reproducibility finding

No `package-lock.json` or `npm-shrinkwrap.json` is present on `feature/stabilization-ci`. The workflow currently uses `npm install`, which can resolve newer versions allowed by package version ranges on later runs. Before production release, generate and commit a reviewed npm lockfile, then use `npm ci` in CI for deterministic installs.

## Payment and release safety

- Live payment processing must remain disabled.
- Do not merge a draft pull request solely because CI is green.
- Keep supplier costs and sourcing details restricted to authorized staff; never expose them in public catalogue responses.
- Keep orders unpaid until authenticated provider-side confirmation and exact amount/currency/reference validation succeed.
- Before production payments, complete a provider-specific review of webhook authentication, duplicate events, retries, expiry, reconciliation, refunds, and operational alerting.
- Preserve `main` until the owner explicitly approves integration and the final PR diff has been reviewed.
