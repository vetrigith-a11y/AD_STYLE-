# AD STYLE Security Review Summary

## Status

The two medium-confidence public exposure findings identified by the review were corrected.

| # | Severity | File | Lines | Vulnerability | Confidence |
|---|----------|------|-------|---------------|------------|
| 1 | 🟡 MEDIUM | server/src/services/sigmaCatalog.js | 25-42 | Public Sigma product identifiers and model codes were returned to unauthenticated users | 9/10 |
| 2 | 🟡 MEDIUM | server/src/app.js | 84-91 | GLB static files were publicly readable without publication or authentication checks | 9/10 |

## Remediation

1. Public Sigma catalogue items now use opaque public IDs. Sigma IDs and model codes are excluded from public catalogue responses.
2. Direct 3D model static access now requires an authenticated admin session.
3. The public website catalogue exposes opaque image and GLB proxy URLs for published products.
4. Public product and catalogue responses use short browser cache lifetimes; live stock remains read through Sigma.
5. Public website, Sigma, and static-GLB protections are covered by read-only regression tests.
