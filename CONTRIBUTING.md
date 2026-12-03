# Contributing & Change Requests

## Read-Only Public Access & Issues-Only Policy

1. **No External Pull Requests or Branches**
   - External users have read-only access and cannot create branches on this repository.
   - External Pull Requests (including from forks) are not accepted and are automatically closed by `.github/workflows/reject-external-prs.yml`.
   - All bug reports, change requests, and feature ideas should be submitted by opening a **GitHub Issue**.
2. **No Direct Commits or Pushes to `main`**
   - `main` is strictly protected. All changes must arrive via an internal Pull Request from a feature or fix branch (`feat/*`, `fix/*`, `chore/*`, `docs/*`).
3. **Human-Only PR Approval & Merge (`@joemc-source`)**
   - Only `@joemc-source` (CODEOWNER in `.github/CODEOWNERS`) is authorized to approve and merge Pull Requests into `main`.
   - Automated agents may only push feature branches and open Pull Requests — **never** approve or merge them.
4. **Local Git Hook Protection**
   - Enable the repository's pre-push hook to prevent accidental pushes to `main`:
     ```bash
     git config core.hooksPath .githooks
     ```
