# Implementation decisions | 24 November 2026

These are working defaults selected for the handoff. Named studio owners can amend them prospectively. Existing signed brief snapshots and decided approvals retain their original terms.

| Area | Implement now | Who validates before a live pilot |
| --- | --- | --- |
| Access | Project membership for all clients, even when two projects belong to the same brand. Single studio role or Admin + Sales. Admin has finance rights. Design Head sees status only. Artists see own load. Client sees assigned reviewer/producer display names; no directory of other artists. | Studio Admin and Design Head |
| Approval | One active Owner per client project. One named Reviewer backup can submit feedback and decide creative approvals. Owner alone signs brief and scope/date/price changes. Transfer the Owner transactionally and keep historical signatures. | Producer |
| Calendar | Mon–Sat, 09:00–17:00 IST. Eight working hours for a review. Freeze calendar version at brief lock. The lock date is day zero. Default contract is 12 working days, independent of template length. | Design Head replays a past delayed job |
| Scope | One project per film, related projects share a campaign key. The accepted brief enumerates versions of scope for main edit, cutdowns, still count and exports. Use a distinct deliverable per contracted format when approvals differ. | Sales and Design Head |
| Feedback | Three counted changes per project by default. Support per-stage terms if signed. Human flag for conflicts. Approvals, reopens-only and wholly out-of-scope submissions remain free. Sales prices extra rounds per deal, with no global assumed price. | Sales and producer |
| Commercial | Default 50/50, advance before lock, project obligations paid before client masters. Offer other signed terms. An advance/early-release override needs a dated reason, actor and scope. Early release never settles debt. | Accounts |
| Reporting | Original-currency totals for INR and USD. Show cash, TDS and other settlement adjustments separately. Manual entry from the actual accounting tool. No booking based on file name or inferred invoice date. | Accounts chooses issuer before live invoice entry |
| Media | Regional S3 and regional worker are the reference path. Use local adapters and synthetic fixtures initially. Evaluate one managed reviewer against India storage/processing, permission model, private drafts, frame identity, export and cost. Choose it only if it passes. | Engineering, studio owner |
| Service operations | Keep originals, renditions, backups and data-bearing logs within the approved regional boundary. Approve minimum external message payloads and providers separately. Use a session-checked gateway for masters, including range requests. Give analytics project-neutral events by default. | Engineering and studio owner |
| Channels | WhatsApp links navigate; email handles sign-in for invited clients. Record opt-in and honour revocation. Billing-only contacts receive invoice emails without credentials. Locally use a mail capture service and fake WA sender. | Sales and client services |
| Launch scope | Pipeline branding. Basic scheduling, scoped access, review, manual billing and controlled release are pilot features. Full configurable admin, board and richer reporting follow pilot evidence. | Studio owner |

Keep a decision record for any amendment with date, decider, rationale, user impact, affected PRD sections, fixture changes and tests. Use blank approval fields until the named people actually confirm.

## Validation evidence to collect

Engineering records device/OS/browser, file size and source FPS, network interruption, part list and checksum, first-frame time, frame match, retry and cleanup. Compare product fit, unit cost per input minute, storage/egress and vendor location for both media paths. Sales and Accounts provide redacted examples for a real 50/50 job, TDS and USD partials. The producer tests one previously disputed wait and one missed fix. Confirm identity retention, approved external processors and backup recovery with the studio before using client materials.

## Decision records

### DR-001: Project-scoped access for Client Owners within the same brand/company

- **Date:** 2026-11-25
- **Decider:** Engineering (working pilot default; pending studio confirmation)
- **Approved by:** ________________________ (Studio Admin) · **Date:** ____________
- **Affected PRD sections:** PRD §10.2 (Client Owner visibility), `AUTH-02`
- **Rationale:** Enterprise brand clients (e.g. Lumen Kitchens, Bosch, Bajaj, Havells) run confidential campaigns across separate business units under one company entity. Allowing a Client Owner on Project A to automatically read Project B of the same company would leak unannounced launches across teams. Therefore, all client users—including Client Owners—require an explicit `active` row in `project_members` to view or act on any project, returning `404` for uninvited sibling projects under the same company.
- **User impact:** A Client Owner who owns multiple projects for their brand must be invited to each project at kickoff (or added by Studio Admin/Design Head) to see it in their project list.
- **Fixture / test impact:** Matches `docs/seed-data.json` (`lumen_kitchens` Priya/Meera/Karan split) and `AUTH-02` in `tests/auth/auth-matrix.test.ts` plus `tests/m1/review-fixes.test.ts`.

