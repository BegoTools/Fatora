# Production smoke and service acceptance tests

Run the complete local harness with:

```powershell
npm run test:e2e
```

It builds the production Vite bundle, starts a local Vite preview on `127.0.0.1:4173`, opens it with the already-installed Puppeteer browser, and validates that the login shell plus the published Sales, Treasury, and Reports route chunks are available. It then runs isolated service acceptance checks for offline sync recovery, a signed backup/restore round trip, and a failed POS printer command. `npm run typecheck` remains the separate strict TypeScript gate.

The harness is intentionally local-only: it supplies in-memory transports and device drivers, does not read credentials, and never calls Supabase, GitHub, or a real POS device. The application currently uses module navigation after login rather than URL routes, so role-specific navigation is validated at the published-chunk boundary; authenticated role authorization remains covered by the application tests.

Use `npm run test:e2e:services` when the build/browser smoke has already run and only the isolated acceptance checks are needed.

Run `npm run test:e2e:recovery` for a separate browser acceptance check using actual IndexedDB and a full page reload. It creates a synthetic partial-payment sale through the reducer, persists its snapshot and outbox, reloads the page, restores the signed backup into a separate database key, compares all business fields, and verifies exactly one transport write after reconnection. The browser context is new and isolated; external HTTP requests are blocked. The cloud transport is deterministic and deliberately unavailable during the first phase. This proves browser persistence and recovery, not a live provider connection, Tauri restart, or complete cashier/manager/accountant UI acceptance.
