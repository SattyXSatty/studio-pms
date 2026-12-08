# Working on Pipeline

Use docs/PRD.md as the product contract. DECISIONS.md fixes pilot defaults, docs/IMPLEMENTATION_PLAN.md sets feature order, and docs/ACCEPTANCE.md plus docs/test-vectors.json define the evidence required. Screen designs illustrate states. If an example conflicts with the contract, identify the discrepancy and correct the fixture and test together. The PDF mirrors the Markdown.

## Implementation rules

- Build feature slices, adding migrations and seeded examples with each one. Use Next.js App Router, TypeScript, Tailwind, Postgres and Drizzle. Use the bundled font faces and design tokens. Keep the scheduler and monetary arithmetic independent of UI and providers.
- Every request uses an authenticated studio context and explicit access policy. Use scoped queries, endpoint-specific field selections and tenant-aware database policies. Enforce the same restrictions on search, counts, file requests, version renditions, queues, sockets, analytics and exports. Out-of-scope resources return 404.
- Allowed studio roles are a single role or Admin + Sales. Admin alone has finance rights. Artist sees assigned production work after kickoff, including internal project threads and internal versions. Artist gets no money, prospect, client-contact or other-artist load. Design Head sees status only. Client Owner and Reviewer require active project membership. Only the Owner can access issued project invoices and priced changes. Backup can submit rounds and approve creative work. Private drafts never reach the studio before submission.
- Snapshots bind accepted scope, calendar, workdays and release rules. Keep project contractual date, adjusted date and operational forecast distinct. Use dated allocation minutes per artist. Never count a wait/hold interval twice.
- Never charge for approval or an exclusively reopened fix. Freeze submitted comments and version anchors. Deduplicate submissions, invoice triggers, approvals and notifications. Atomically persist decisions and outbox events. Resolve approver races in the database.
- Store money in integer minor units with ISO currency. Separate cash, TDS, credits and write-offs. Invoice numbers/PDFs originate in the accounting tool. Check every release-required obligation, including unbilled installments and approved additions. Check creative approval and membership independently of the financial override.
- Authenticated masters must recheck access on every new request, including ranges. Test frame/asset identity, multipart resume, watermarking, retry and restoration with actual media before a client pilot.
- Keep demo identities and providers local/fake by default. Document environment variables in .env.example. Do not send to real people or provision vendor accounts as part of local verification.
- Use the established dark brand design and local fonts, visible focus, reduced motion, keyboard support, and complete client flows at 375 px. Do not use screenshots as the UI.

## Work cadence

Read the kickoff prompt. Start with the requested M0/M1 plan. For each approved milestone, implement migration, source, tests and a reproducible demo. Log any new assumption in DECISIONS.md. Distinguish automated results, manual evidence and external dependencies in the completion note. Preserve the original stage-by-stage approval cadence.
