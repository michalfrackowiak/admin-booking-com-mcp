# Release checklist

Version bump convention: `v0.1.0`, `v0.2.0`, … following semver (feature →
minor, fix → patch). Each release is tagged `v<version>` and cut from `main`.

Before tagging `vX.Y.Z`:

1. Bump `version` in every `package.json` (root and each workspace package that
   publishes to npm: `@abm/admin`, `@abm/mcp-server`).
2. `pnpm install --frozen-lockfile` (lockfile must resolve).
3. `pnpm build` — all TypeScript projects must compile.
4. `pnpm test` — all tests must pass (CI also enforces this on PRs).
5. Manual live checklist (run by the user):
   - login to the extranet,
   - one read-only scenario run,
   - one dry-run of a mutating scenario,
   - check run history, screenshots and exports.
6. Tag: `git tag vX.Y.Z && git push origin main --tags`.
7. The Release workflow (`.github/workflows/release.yml`) publishes the
   `admin-booking-admin` and `admin-booking-com-mcp` npm packages and
   creates a GitHub release.

Version bump script (optional, verifies all versions match):

```bash
node scripts/bump-version.mjs v0.2.0
```
