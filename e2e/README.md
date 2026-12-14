# Production smoke and service acceptance tests

Run the complete local harness with:

```powershell
npm run test:e2e
```

It builds the production Vite bundle, starts a local Vite preview on `127.0.0.1:4173`, opens it with the already-installed Puppeteer browser, and validates that the login shell plus the published Sales, Treasury, and Reports route chunks are available. It then runs isolated service acceptance checks for offline sync recovery, a signed backup/restore round trip, and a failed POS printer command. `npm run typecheck` remains the separate strict TypeScript gate.

The harness is intentionally local-only: it supplies in-memory transports and device drivers, does not read credentials, and never calls Supabase, GitHub, or a real POS device. Note that this isolation applies strictly to running the automated synthetic E2E test suites; for actual development and release work on the primary project workspace (`C:\Users\ahmed\Desktop\AntiGravityEasy Store\Easy Store ERP Project\Kimi_Agent_Easy Store ERP Project`), applying Supabase changes (`xlbunuzlvnbzmfuhuuna`), committing/pushing to GitHub (`BegoTools/Fatora`), and publishing updates/releases (`BegoTools/BegoTools-Fatora-Releases` via `.github/workflows/release.yml` or `Fatora-Release-Publisher.bat`) are authorized per `docs/HANDOFF_AR.md` and `Fatora_ERP_Plan_AR.md`. The application currently uses module navigation after login rather than URL routes, so role-specific navigation is validated at the published-chunk boundary; authenticated role authorization remains covered by the application tests.

Use `npm run test:e2e:services` when the build/browser smoke has already run and only the isolated acceptance checks are needed.

Run `npm run test:e2e:recovery` for a separate browser acceptance check using actual IndexedDB and a full page reload. It creates a synthetic partial-payment sale through the reducer, persists its snapshot and outbox, reloads the page, restores the signed backup into a separate database key, compares all business fields, and verifies exactly one transport write after reconnection. The browser context is new and isolated; external HTTP requests are blocked. The cloud transport is deterministic and deliberately unavailable during the first phase. This proves browser persistence and recovery, not a live provider connection, Tauri restart, or complete cashier/manager/accountant UI acceptance.

Run `npm run test:e2e:ui` to test the store interface on loopback with synthetic data and a new browser profile. The Vite test server substitutes authentication, license and update providers in memory. It exercises the real React application, dashboard in both languages, invoice navigation, read-only and empty roles, a POS sale persisted to IndexedDB, and the backup dialog error state. These tests do not verify server authorization or native window closure.

The production smoke test accepts `E2E_DIST` to select an isolated build directory, blocks external requests and requires the login password field to render. For a full local verification, also run `npm run lint`, `npm test`, `npm run test:e2e` and `npm run test:e2e:recovery`.

Run `npm run test:e2e:checkout` to exercise checkout with separate Puppeteer profiles, real IndexedDB transactions and a synthetic, versioned RPC server. The suite covers concurrent and offline registers, aborted transactions and retry, repeated shortcuts, discount approval, fees, split tenders and switching customers. Set `PHASE01_CAPTURE` to a new directory to capture screenshots. You can select cases by name, for example `npm run test:e2e:checkout -- offline failed split`. Tests do not touch a live database. Run `npm run test:e2e:checkout -- review mixedChanges lostResolution lostResponse retryTransport scoped` for the phase 02 scenarios. These use a simulated stock receipt, two separate browser profiles, aborted recovery writes, restricted readback, an interrupted server acknowledgement and an automatic retry. The mixed scenario injects a synthetic voucher, price and design change into the local snapshot.

## Phase 04 accounting

Run `npm run test:e2e:phase04` for Arabic and English reconciliation. The harness compares rendered rows with the printable table and decoded Excel file, extracts text from browser PDFs and compares four reports across shift close and reopen. Set `PHASE04_CAPTURE` to an empty directory to retain the evidence. Use `PHASE_BASELINE_DIR` with `node e2e/run-phase00-baseline.mjs` to keep timing files separate from the original baseline.

## Phase 09 release verification

Run `npm run test:e2e:postgres` after `npm ci`. PGlite runs H1 and the Phase 04 and 09 migrations in memory with synthetic identities. CI and the release workflow both check scoped writes, version conflicts, cost settlement and warehouse access.

Run `npm run test:e2e:phase09` to compare the small fixture with 5,000 items and 10,000 historical sales. Both runs close Chromium and reopen the same isolated profile, compare the full store with a restored signed backup and check locale, theme and invoice customization. Metrics and screenshots go under `.tmp/phase09/{baseline,large}`. Leave `PHASE_BASELINE_DIR` unset when running both sizes.
