# LendLoop

**Borrow what you need. Lend what you don't.**

A neighborhood tool-lending board. Neighbors list tools, request to borrow them for a date range, and approve, decline and close loans. n8n handles notifications and overdue reminders.

Stack: Next.js 16 (App Router) · Clerk · Convex · n8n (self-hosted, Docker) · TypeScript

---

## Contents

- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Architecture](#architecture)
- [Roles and access control](#roles-and-access-control)
- [n8n integration](#n8n-integration)
- [Security and data-minimization decisions](#security-and-data-minimization-decisions)
- [Testing](#testing)
- [What I'd change for production](#what-id-change-for-production)

---

## Quick start

Prerequisites: Node 20.9+, Docker, and a free [Clerk](https://clerk.com) account. A Convex account is optional, because Convex can run locally.

```bash
npm install

# 1. Convex: starts a local backend (or `npx convex dev` to use a cloud project)
CONVEX_AGENT_MODE=anonymous npx convex dev     # keep running; writes .env.local

# 2. Clerk (in another terminal)
#    Dashboard -> Integrations -> Convex -> Activate, then copy the Frontend API URL.
#    Make sure the session token includes the user's email and name.
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://<your-app>.clerk.accounts.dev
npx convex env set ADMIN_EMAILS you@example.com
#    Add NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY to .env.local

# 3. Shared HMAC secret, same value on both sides
SECRET=$(openssl rand -hex 32)
npx convex env set N8N_WEBHOOK_SECRET "$SECRET"
npx convex env set N8N_LOAN_WEBHOOK_URL http://localhost:5678/webhook/lendloop-loan-events
cp .env.n8n.example .env.n8n
#    In .env.n8n: N8N_ENCRYPTION_KEY=$(openssl rand -hex 32) and LENDLOOP_HMAC_SECRET=$SECRET

# 4. n8n
docker compose up -d
./scripts/n8n-bootstrap.sh       # imports the credential + workflows and publishes them

# 5. App
npm run dev                      # http://localhost:3000
```

Optional demo data, including an overdue loan for the reminder workflow:

```bash
npx convex run seed:demo
docker compose exec -e N8N_RUNNERS_BROKER_PORT=5690 n8n n8n execute --id=LendLoopRemindWf
```

To open the n8n editor, go to http://localhost:5678 and create the owner account on first visit. In the editor, the "Run manually" trigger on the reminder workflow runs it on demand.

**Local networking note.** With a local Convex backend, Convex reaches n8n at `localhost:5678`, and n8n reaches Convex at `host.docker.internal:3211`, which is what the bootstrap script defaults to. With a Convex cloud deployment, Convex can't reach your laptop, so expose n8n through a tunnel (for example `cloudflared tunnel --url http://localhost:5678`) or use n8n Cloud. Then:
- re-run `npx convex env set N8N_LOAN_WEBHOOK_URL https://<tunnel>/webhook/lendloop-loan-events`
- re-run `CONVEX_SITE_URL=https://<deployment>.convex.site ./scripts/n8n-bootstrap.sh`

## Environment variables

| Where | Name | Purpose |
| --- | --- | --- |
| `.env.local` (Next.js) | `NEXT_PUBLIC_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_SITE_URL`, `CONVEX_DEPLOYMENT` | Written by `npx convex dev` |
| `.env.local` (Next.js) | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk |
| Convex deployment | `CLERK_JWT_ISSUER_DOMAIN` | Issuer Convex verifies Clerk JWTs against |
| Convex deployment | `ADMIN_EMAILS` | Comma-separated emails that get the `admin` role |
| Convex deployment | `N8N_WEBHOOK_SECRET` | HMAC secret, used both to sign outgoing and verify incoming requests |
| Convex deployment | `N8N_LOAN_WEBHOOK_URL` | n8n loan-event webhook |
| `.env.n8n` | `N8N_ENCRYPTION_KEY` | Encrypts n8n's credential store |
| `.env.n8n` | `LENDLOOP_HMAC_SECRET` | Read only by the bootstrap script, to create the n8n credential |

Every `.env*` file is gitignored. The exported workflow JSON contains no secrets: the HMAC secret lives in an n8n **Crypto credential** ("LendLoop HMAC"), and the workflows only reference it by id.

## Architecture

```
 Browser (Next.js + Clerk)
   │  Clerk JWT on every Convex call
   ▼
 Convex ──────────────────────────────────────────────────────────────┐
   queries/mutations: every rule enforced here (lib/auth.ts)          │
   loan change ──► automationEvents row ("pending")   ┐ same          │
               └─► scheduler → notify.dispatch       ┘ transaction    │
                       │ POST, HMAC-signed, retries with backoff      │
                       ▼                                              │
 n8n  ── Loan notifications: Webhook → verify HMAC → notify → 200/401 │
      ── Overdue reminders: daily 09:00 UTC                           │
           signed GET /n8n/overdue-loans ◄────────────────────────────┤
           → send reminder per loan                                   │
           → signed POST /n8n/reminder-status (idempotent) ──────────►┤
      ── Error handler: any failed run → signed POST /n8n/workflow-error ┘
```

| Path | What it is |
| --- | --- |
| `convex/schema.ts` | `users`, `tools`, `loans`, `reminders`, `automationEvents` |
| `convex/lib/auth.ts` | `requireUser`, `requireAdmin`, `requireOwnedTool`: the access-control checks |
| `convex/tools.ts`, `convex/loans.ts`, `convex/users.ts` | Public API used by the UI |
| `convex/notify.ts` | Outbox and signed delivery to n8n |
| `convex/http.ts`, `convex/automation.ts` | Signed endpoints n8n calls |
| `convex/lib/hmac.ts` | Signing and verification, used in both directions |
| `n8n/workflows/*.json` | Exported workflows |
| `scripts/n8n-bootstrap.sh` | Imports the credential and workflows, then publishes them |
| `scripts/signed-request.mjs` | Calls a Convex endpoint as n8n would, for testing without n8n |
| `tests/` | Access-control, idempotency and HMAC tests |

**Why an outbox.** The mutation that changes a loan also inserts a `pending` automation event, in one transaction, and schedules delivery. A notification can't be lost between "loan approved" and "call n8n". Each attempt is recorded, and failures stay visible on the loan and in the admin view.

## Roles and access control

| Action | user | admin |
| --- | --- | --- |
| See public list (name and category only) | yes, even signed out | yes |
| Create a listing | yes | yes |
| Edit or delete a listing | own only | own only for edit; can **remove any** |
| Request to borrow | not their own tools | same |
| Approve, decline, mark returned | lender of that loan only | lender of that loan only |
| Cancel a request | borrower of that loan only | same |
| View all loans, mark Trusted Lender, see automation failures | no | yes |

- **Every rule lives in Convex functions** (`convex/lib/auth.ts` plus per-function checks). The UI hides buttons for convenience only. The tests call the functions directly to prove the rules hold without the UI.
- **The role is never client input.** `users.syncMe` takes no arguments. It reads name and email from the verified Clerk JWT and derives the role from `ADMIN_EMAILS` on the server.
- **"Not yours" and "doesn't exist" return the same error**, so ids can't be probed.
- The proxy (`src/proxy.ts`) redirects signed-out users away from app pages. That's a UX guard, not the security boundary.
- Business rules are also enforced on the server:
  - dates are validated, with a 30-day maximum loan
  - no borrowing your own tool
  - no overlapping approved loans
  - one pending request per borrower per tool
  - an owner can't delete a tool while it's out

## n8n integration

| Workflow | Trigger | Does |
| --- | --- | --- |
| `LendLoop · Loan notifications` | Webhook (POST) | Verifies the HMAC, checks the payload has every field the message needs, sends a mock notification to the one person who needs it, and responds 200. A bad signature gets a 401; a signed but incomplete payload gets a 400 listing the missing fields. |
| `LendLoop · Overdue reminders` | Daily 09:00 UTC, plus manual and CLI triggers | Fetches overdue loans with a signed request, sends a reminder per borrower, and writes each status back with a signed, idempotent request |
| `LendLoop · Error handler` | Error Trigger, plus every 15 minutes | Set as the error workflow for both of the above. Reports the failure to Convex, where it shows in the admin view. If Convex is unreachable, the report waits in an n8n Data Table and is re-sent every 15 minutes until Convex accepts it. |

**Signing scheme (both directions):**

```
message   = `${timestamp}.${METHOD}.${pathname}.${body}`
signature = hex(HMAC-SHA256(secret, message))
headers   = x-lendloop-timestamp, x-lendloop-signature
```

- Including the method and path stops a signature for one endpoint from being replayed against another.
- Timestamps older than 5 minutes are rejected.
- Comparison is constant-time.
- Convex → n8n sends `{"payload": "<signed JSON string>"}`, so n8n verifies the exact bytes that were signed, not a re-serialized copy.

**Idempotency:**
- Reminder write-backs are keyed on `${loanId}:${date}`. A retry of a successful write returns `duplicate: true` and changes nothing. A retry after a failure upgrades the row to `sent`. Convex rejects a key that doesn't match its loan and date.
- `GET /n8n/overdue-loans` leaves out loans already reminded today. Re-running the whole workflow therefore can't send a second reminder.
- Outgoing notifications carry the outbox event id as an `idempotency-key` header, and a retry reuses the same id. **n8n doesn't dedupe on it yet**: if n8n sends a message but its 200 is lost, a retry sends it again. Closing that gap is listed under production changes below.
- Workflow error reports are keyed on `${n8nInstance}:${workflowId}:${executionId}`, so a re-sent report never creates a second row, and execution ids that restart after an n8n database reset can't collide with old ones.

**Failure handling:**
- **Convex → n8n:** up to 5 attempts with exponential backoff (10s, 20s, 40s, 80s). Each failure is recorded as **transient** (ran out of attempts: network error, 5xx, 408, 429) or **permanent** (any other 4xx, missing configuration, or a recipient with no email on file, which is recorded without sending). Every attempt is recorded on the loan.
- **Manual retry:** the loan's lender or borrower, or an admin, can click **Retry** on a failed notification. Retry is offered, and allowed by the server, only when (1) the failure was transient, (2) the loan is still in the state the message announces, so a "requested" message is never sent for a request that was since cancelled, and (3) it has been retried fewer than 3 times. The same check drives the button and the mutation, so the UI never offers a retry the server would refuse. A retry starts a fresh round of 5 automatic attempts but keeps the cumulative attempt count and last error, so the history survives.
- **n8n → Convex:** every HTTP Request node retries 3 times, 5 seconds apart.
- **Reminder sending:** a failed send is written back as `failed` instead of stopping the batch.
- **Workflow failures:** any failed run triggers the error workflow, which reports it to Convex.
- **When Convex itself is down:** the error workflow can't report, so it stores the report in an n8n Data Table (`lendloop_unreported_errors`, created automatically) and re-sends it every 15 minutes. A Data Table is used rather than workflow static data because static data is saved whole at the end of each run, so two overlapping runs could overwrite each other's queue; table rows are written individually. Only network errors, 5xx, 408 and 429 are queued. Any other 4xx (for example a 401 after a one-sided secret change) is logged as `[lendloop:error-rejected]`, with a hint to check the secrets, instead of being retried for days under the wrong diagnosis. Reports still undelivered after 7 days are logged and dropped.
- **When the reminder run never reports at all** (n8n down, or both n8n and the network failing): a Convex cron at 10:00 UTC, an hour after the run, checks whether loans the run should have handled exist but no reminder outcome came back that day. If so, it flags a failure in the admin view, so Convex doesn't depend on n8n to report its own absence. The check uses the same eligibility rule as the endpoint n8n calls, and ignores loans approved after that morning's run, so it doesn't raise false alarms.
- **Bad payloads:** a signed request missing fields gets a 400 instead of crashing the workflow. Convex treats it as permanent and marks the notification failed on the loan.

**Activity on each loan (bonus).** Loan cards show recent automation, for example "Notification (approved) delivered · 2 min ago" or "Overdue reminder sent · 2 days ago".

## Security and data-minimization decisions

- **Minimal payloads.** n8n receives only what one message needs: recipient first name and email, the counterpart's first name, tool name, dates and status. It never receives user ids, Clerk ids, descriptions, or anyone else's email.
- **Minimal UI exposure.** The public page shows tool name and category only. Signed-in browsing shows the owner's first name, never their email. Only admins see emails, in the user table.
- **Logging.** The n8n mock senders log the event type and first name, not the message body or email. Convex logs only why a signature failed, and n8n callers just get `unauthorized`.
- **Validation.** All input is validated: field lengths, category and condition enums, ISO dates, and strict JSON shape checks on the HTTP endpoints.
- **Secrets.** Secrets are kept in Convex environment variables and an n8n credential, never in code or the exported JSON. n8n runs with `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`, so workflows can't read environment variables at all.
- **Seed data.** The seed functions are `internal`: they can only be run with the deploy key, never from a browser.

## Testing

```bash
npm test          # Vitest + convex-test: 33 tests (access control, idempotency, HMAC, failure detection, retry rules)
npm run typecheck
npm run lint
npm run build
```

`scripts/signed-request.mjs` calls the Convex endpoints exactly as n8n does, including with wrong secrets and stale timestamps.

These were verified against a running local stack (Convex local backend plus n8n 3.4.2 in Docker):
- a valid signed event is delivered
- n8n returns 401 for an unsigned or wrongly signed request
- the reminder workflow writes back once, and a re-run is a no-op
- a failing workflow lands in the admin "Automation failures" list
- a signed but incomplete payload gets a 400 with the missing fields; a complete one gets a 200
- with the Convex backend paused, a failing workflow's report is queued in the n8n Data Table and delivered by the re-send once Convex is back, leaving the table empty
- with mismatched secrets, Convex's 401 is logged as `[lendloop:error-rejected]` and nothing is queued
- in the UI: list a tool, request, approve, refuse an overlapping approval, decline, mark returned, cancel; each step shows its delivered notification on the loan
- with Docker stopped, notifications fail after 5 attempts and show in red on the loan; after restarting n8n, **Retry** delivers them

## What I'd change for production

- **Real delivery channel.** Swap the mock Code nodes for an Email (SMTP or Postmark) or Slack node with its own n8n credential. Add per-user notification preferences and an unsubscribe.
- **Deduplicate on the n8n side** using the `idempotency-key` header and an n8n Data Table. That covers the case where n8n delivered but its 200 response was lost.
- **Secret rotation.** Support two active HMAC secrets (current and next) so rotation needs no downtime. Use n8n external secrets or a vault rather than credentials imported from an env file.
- **Network.** Run n8n behind TLS on a private network or VPN, or allowlist only Convex's egress IPs. Add rate limiting on the Convex HTTP endpoints.
- **Audit log.** Record admin actions (removals, Trusted Lender changes) in an append-only `auditLog` table. Use Clerk Organizations if this became multi-tenant B2B.
- **Observability.** Use Sentry for the Next.js app and Convex functions, and forward Convex log streams to Datadog. Alert (not just display) when automation failures exceed a threshold, when the outbox backlog grows, or when the missed-run check fires.
- **Scale.** Paginate the list queries, store tool availability on the tool row instead of computing it per read, and add a cron in Convex that re-drives `pending` events stuck past a time limit.
- **Hardening.** Set CSP and security headers, add Clerk bot protection on sign-up, run dependency scanning in CI, and run `npm test`, typecheck, lint and build on every PR.
- **Data retention.** Purge `automationEvents` and `reminders` after N days, and delete a user's data when their Clerk account is deleted, using a Clerk webhook verified with Svix.
