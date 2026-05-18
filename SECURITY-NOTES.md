# Security Notes — TT_Auto

**Generated:** 2026-05-17 by full-host npm audit
**Master report:** `/Users/macmini/projects/NPM-SECURITY-AUDIT.md`
**Audit counts:** 0 critical / 1 high / 2 moderate / 0 low (3 total)

## Findings specific to this project

Minimal exposure. Likely transitive.

### Project-specific
- Monorepo with `dashboard` workspace — confirm where the hit lives.

## Risk-ranked fixes

### Safe
```bash
npm audit fix
# Also in dashboard/
cd dashboard && npm audit fix
```

## Next session: please assess
1. Which workspace has the high? `npm audit` at root + in `dashboard/`.
2. Apply per workspace.

## Decline criteria
- None expected.
