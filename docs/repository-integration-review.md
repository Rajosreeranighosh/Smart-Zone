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
- PR #1 and PR #2 were both open and marked draft during this review.
- Because the payment branch is 65 commits ahead of the storefront branch with no commits behind, PR #2 is the superset integration candidate. Do not merge PR #1 separately after PR #2 is merged; reassess or close PR #1 after the superset PR is integrated.

## CI observations

The CI workflow exists on the feature branches and runs on pushes to `main` and `feature/**`, and on pull requests targeting `main`. The latest `main` commit checked during this review had no associated push workflow run and no combined status entries. This is an absence of reported checks, not a passing result.

This branch is intended to trigger the existing feature-branch CI without changing application runtime code. Confirm the resulting run before treating any validation as passed.

## Safety constraints

- Keep live payment processing disabled.
- Do not merge draft pull requests or unverified code.
- Preserve the existing `main` branch until the superset feature branch passes database migrations, typecheck, tests, lint, and production build.
- Review payment provider authentication, webhook verification, duplicate event handling, expiry, and reconciliation before any production payment enablement.
