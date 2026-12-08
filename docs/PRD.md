# Pipeline by Xperienz — CGI Project Management Portal

Product Requirements Document · v1.2 · Nov 24, 2026

Implementation edition · 24 November 2026. This local Markdown is authoritative. See [delivery plan](IMPLEMENTATION_PLAN.md), [acceptance cases](ACCEPTANCE.md) and [decisions](../DECISIONS.md).

## 1. Summary

Pipeline is a client portal where each Xperienz CGI project lives on one page with one timeline, from the confirmed deal to the final payment. Sales records the confirmed scope, Accounts records collections and the studio controls final release. Clients upload assets and leave feedback on frames. The studio assigns artists and moves milestones. Everyone sees the same progress line, who the project is waiting on, and how many revision rounds are left.

**Product promise:** at any moment, the client and the studio can answer three questions in under 5 seconds. Where is the project? Who is it waiting on? How many rounds are left?

### The problem today

New CGI projects arrive every week. Each runs 10–12 working days with 3 revision rounds included.

- **Feedback is scattered.** It arrives over WhatsApp, email and calls. Comments get missed, contradict each other, or trickle in one at a time, so a "round" has no clear start or end.
- **Progress is invisible.** Clients see nothing between deliveries and ask "any update?". The account manager becomes a human status page.
- **Delays have no owner.** Late client assets and slow approvals are not recorded, so the studio absorbs them against the 10–12 day promise.
- **Rounds are not counted.** A 4th or 5th round, or new asks dressed up as feedback, happen without a commercial conversation.
- **Handoff leaks.** Sales closes the deal on email, WhatsApp or a call. The design head hears about it later, second-hand, and loses 1–2 days at kickoff.
- **Money lives in spreadsheets.** Quote values, advances, balances, extra-round charges and overdue invoices are tracked separately, so nobody sees what each project is owed.

### What we are building

A 3-page web app (Projects, Project workspace, Review) plus a studio-only revenue view:

1. Sales logs each deal once the client confirms it over email, WhatsApp or a call. The design head is notified instantly.
2. The design head accepts, assigns the team, and only then is the client invited to the portal.
3. The client uploads the brief and files and confirms the terms. The timeline starts.
4. Editable milestones, marked complete by the studio, the client or both, push the pipeline forward.
5. Feedback is pinned to frames and grouped into numbered rounds; out-of-scope asks become priced change requests.
6. Every project's value, invoices, payments and dues are tracked in the same place.

## 2. Goals, non-goals and success metrics

Version 1 succeeds if every live project runs through Pipeline and no client feedback lives outside it.

### Goals

1. One source of truth per project: brief, files, versions, feedback, approvals, messages and money.
2. A live timeline both sides trust, with delays attributed to whoever caused them.
3. Feedback that is structured, numbered by round, and traceable to a fix.
4. A clean sales-to-production handoff: a logged deal reaches the design head in under 1 minute.
5. Simple enough that a client reviewer needs no training and can work from a phone link sent on WhatsApp.
6. Every project's value, invoices, payments received and dues visible to the studio, per project and across all clients.

### Non-goals for v1

- **Client communication before confirmation.** Enquiries, quotes and negotiation stay on email, WhatsApp and calls. Sales records only the outcome in Pipeline.
- **Bookkeeping and tax filing.** Legal tax invoices are issued from the accounting tool (e.g. Zoho Books or Tally). Pipeline records them and tracks what is paid.
- **Online payment collection.** Clients pay by bank transfer, UPI or cheque as today; a payment gateway is Phase 2.
- **Artist time tracking and timesheets.** So v1 shows revenue, not profit per project.
- **Rendering, render-farm or DCC integrations** (Blender, Maya, Houdini, C4D).
- **Native mobile apps.** The web app must work fully on a phone; a PWA comes later.

### Success metrics

Baselines are unknown today. Measure them manually for 2 weeks before launch.

| Metric | Target after 90 days | How it is measured |
| --- | --- | --- |
| Projects run fully in Pipeline | 100% of confirmed projects | Deals logged vs projects signed |
| Feedback given outside Pipeline | Under 10% of rounds | Rounds logged "on behalf of" the client from WhatsApp or email |
| On-time delivery (studio-attributed days only) | 90% or more | Delivered date vs due date, excluding client-wait days |
| Median client response time at a review gate | Under 24 hours | Time from version shared to round submitted or approved |
| Confirmation-to-kickoff time | Under 4 working hours | Deal logged to design head accepting |
| "Any update?" messages per project | Down 70% | Count of status-request messages |
| Extra rounds and out-of-scope asks billed | 100% | Extra rounds and out-of-scope comments with an approved change request |
| Days sales outstanding | Under 30 days | Average days from invoice date to full payment |
| Overdue invoices | Under 10% of amount invoiced | Invoices past due date, by value |

## 3. Users and roles

Six roles cover v1: four on the studio side and two on the client side. The Admin sets each person's studio roles, and Admin can also hold Sales. Artists and client users see only the projects they are members of. Freelance artists are Artists with an access end date. Section 10 has the full rules.

| Role | Side | Who it is | What they need most | Key actions |
| --- | --- | --- | --- | --- |
| Studio Admin | Studio | Founder or operations lead | Control of users, clients, templates and all money | Invite users, manage client companies, edit milestone templates, set working calendar, see all revenue |
| Sales / Accounts | Studio | Owns the client relationship and collections. Can be two people with the same role | Log a closed deal fast, see what every client owes | Log confirmed deals with proof, set payment terms, record invoices and payments, price change requests, chase dues |
| Design Head | Studio | Creative director who also acts as producer | Instant visibility of confirmed work and team load | Accept projects, assign team, edit milestones and dates, run internal review, tag out-of-scope asks. Sees payment status, not amounts |
| Artist | Studio | Modeler, look-dev, animator, lighting, compositor | A clear list of what to fix and by when | Upload versions, resolve feedback items, mark their milestones complete. Sees only assigned projects; never sees prospects or money |
| Client Owner | Client | Brand or marketing manager who signed off the project | Know where things stand and give feedback fast | Upload brief and assets, confirm the brief and terms, submit rounds, approve milestones and change requests, see invoices, invite colleagues, name a backup approver |
| Client Reviewer | Client | Colleagues of the client owner | Add their comments without chasing the owner | View, comment and upload. Cannot submit a round, approve, or see invoices |

A client company's **billing contact** (often their accounts team) gets invoice emails but needs no login.

**Why one Owner or named backup submits a round:** many reviewers on the client side is the main source of conflicting feedback. Reviewers comment freely as drafts. The owner reviews them, removes contradictions, and submits one consolidated round. This rule protects the 3-round limit. The owner can name a backup approver for when they are away, so rounds never stall.

**Personas to design for**

- **Riya, Client Owner** at a consumer audio brand. Reviews renders on her phone between meetings. Wants to approve in two taps and never hunt for the latest version.
- **Arjun, Design Head.** Runs 6–8 projects at once. Starts his day on the Projects page to see what is late, what is waiting on clients, and who is overloaded.
- **Meera, Sales.** Talks to 15 brands on WhatsApp, email and calls. Needs one place to log a closed deal so Arjun can start, and to see which invoices are overdue.

## 4. Information architecture: three pages

The product has three primary pages. Everything else is a drawer or a modal on top of them, so nobody gets lost. Each page is drawn in the [screen designs](../design/README.md).

| Page | Route | Who sees it | Purpose |
| --- | --- | --- | --- |
| Projects | `/projects` | Everyone (filtered by role) | See every project's state at a glance and what needs action; finance roles also get a Revenue tab |
| Project workspace | `/projects/:id` | Authorised studio roles and active project members | The single home of one project: timeline, milestones, files, conversation |
| Review | `/projects/:id/review/:versionId` | Project members | Full-screen viewer to give and resolve feedback on a version |

Global chrome on every page: logo, page title, search (projects and clients), notifications drawer, user menu. Settings (Team and permissions, clients, milestone templates, calendar) are Admin-only and open as a full-height drawer, not a separate page.

### Page 1 — Projects

- **Tabs (Admin and Sales only).** Delivery (default) and Revenue. Everyone else sees Delivery only, without the tab bar.
- **Action strip (top).** Cards for "Ready to kick off", "Waiting on client", "At risk" and "Due this week", with counts. Clicking a card filters the list.
- **Project list.** One row per project: name, client, mini pipeline (one dot per milestone), current milestone, ball-in-court chip (Studio or Client), round counter (e.g. 1/3), due date and health chip.
- **View switch.** List (default) or Board grouped by: Ready to kick off, Brief, In production, In review, Delivered.
- **Team load panel** (Design Head and Admin only). Working days booked per artist this week, from dated allocations per artist, so a full week shows before it is overbooked.
- **Client view.** Clients see only projects to which they have an active invitation accepted and membership as cards with a large progress line and an orange "Your action" banner when something waits on them. A "Contact the studio" link opens WhatsApp or email.
- **Primary button** (Sales and Admin): "Log confirmed deal". Clients have no button to start a project; that conversation happens outside the portal.

**Artist view ("My work").** Only the projects the artist is assigned to, their milestones this week, and comments assigned to them. No action strip, no team load panel, no Revenue tab, no prospects and no won-but-not-started projects.

### Page 2 — Project workspace

- **Header.** Project name, client, stage, due date, health, ball-in-court, "Round 2 of 3", team avatars, a payment-status chip for Design Head, Admin and Sales (e.g. "Advance received"), and one contextual primary action (e.g. "Accept project", "Confirm brief", "Review V2").
- **Overview tab (default).** The timeline graph across the full width, the editable milestone list under it, a "Next up" card, and the activity feed.
- **Files tab.** Brief and inputs (with a required-items checklist), Work in progress (versions grouped by milestone), Final deliverables (locked until release). A Commercial documents folder (PO, confirmation proof, quote PDF) shows to Admin and Sales only.
- **Messages tab.** Two threads: Client (every project member on both sides) and Internal (studio only, marked with a striped banner). Approval cards appear inline. Render role-specific price fields only for the active Owner, Admin and Sales.
- **Billing tab.** Payment schedule, invoices, payments and change requests (section 8). Admin and Sales edit. The Client Owner sees invoices and change requests. The Design Head sees statuses without amounts. Hidden from artists and client reviewers.
- **Settings tab** (Admin/Design Head, with fixed policy constraints). Members and roles, milestone template, included rounds, client response time, working days.

### Page 3 — Review

- **Viewer (left, about 70% width).** Video player with frame-accurate scrubbing and comment markers on the scrub bar, or an image viewer with pin comments. Version switcher (V1, V2, V3).
- **Feedback panel (right).** Comments for this version, filter by Open or Resolved, each with author, timecode or pin number and status.
- **Client actions.** "Submit round 2 of 3" (Client Owner or backup approver) and "Approve milestone".
- **Studio actions.** Assign a comment to an artist, mark it resolved, upload the next version, which links back to the comments it fixes.

### Revenue tab (Projects page, Admin and Sales only)

- **Money strip.** Booked by won date, Invoiced by issue date, Cash received and TDS credited by receipt date, and Settled with its cash/TDS breakdown. Outstanding and Overdue are balances as of the period end, capped at today. Calculate separately in INR and USD, even for unpaid invoices. A USD receipt’s INR bank credit is reconciliation data. See §8.4.
- **Receivables.** One row per open invoice: client, project, invoice number, amount, TDS deducted, due date, age (0–30, 31–60, 60+ days) and status. Row actions: Record payment, Send reminder.
- **Pipeline.** Deals quoted but not yet won, with value and age, so sales can forecast. Entered by sales; clients never see them.
- **Filters and export.** Period, client, currency, sales owner. Export to CSV for the accountant.

## 5. Project lifecycle, milestones and the delivery clock

The main project lifecycle and exception states are listed below. Pre-confirmation communications happen with the client outside the portal; sales only records them. The invited client joins after accepting at kickoff. The delivery clock starts when the brief is locked, not when the project is created, and client waiting time moves the due date automatically.

![Project lifecycle: commercial stages outside the portal, then the milestone review loop](diagrams/project-lifecycle.png)

Each review milestone loops until the client approves; only "requests changes" uses a round.

### 5.1 Project stages

| From | To | Trigger | Who |
| --- | --- | --- | --- |
| — | Lead | Enquiry received by email, WhatsApp or call. Recording it is optional and only for forecasting | Sales |
| Lead | Quoted | Quote sent by email. Sales records the value and uploads the quote PDF | Sales |
| Quoted | Won | Client confirms outside the portal. Sales logs the proof (PO, email or WhatsApp screenshot) and the agreed terms. Design Head and Admin are notified at once | Sales |
| Quoted | Lost | Sales marks it lost, with a reason | Sales |
| Won | Kickoff | Design Head accepts, assigns the team and confirms the template. The Client Owner is invited to the portal | Design Head |
| Kickoff | In production | Required brief items uploaded and the Brief lock card confirmed (it restates rounds, response window and delivery days). Advance received, if this client needs one. **Clock starts** | Client Owner + Design Head |
| In production | Delivered | Final delivery milestone approved | Client Owner or project backup |
| Delivered | Closed | All contracted and approved billable obligations are accounted for and settled, including later-due items, with no unresolved debit | System |
| Any | On hold / Cancelled | Manual, with a reason. On hold pauses the clock | Admin or Design Head |

"In review" on the board is not a stage. It is derived: a project in production with any milestone currently with the client.

### 5.2 Default milestone template

The template below is a starting point. Durations are a proposal to confirm with the studio. Every project can add, remove, rename, reorder and resize milestones.

| # | Milestone | Type | Working days | Completed by | Typical output |
| --- | --- | --- | --- | --- | --- |
| 1 | Brief and assets locked | Client input | 0 (starts the clock) | Both | Required-items checklist complete |
| 2 | Styleframes / storyboard | Client review | 2 | Client | 3–6 frames or an animatic |
| 3 | 3D modeling | Client review | 2 | Client | Clay renders, turntable |
| 4 | Look-dev and materials | Client review | 2 | Client | Material stills |
| 5 | Animation | Client review | 2 | Client | Playblast preview |
| 6 | Lighting and rendering | Internal | 2 | Studio | Rendered sequences |
| 7 | Comp, edit and sound | Client review | 1 | Client | Full film preview |
| 8 | Final delivery | Delivery | 1 | Both | Masters in every agreed format |

**Milestone fields:** name, description, order, type (Internal, Client input, Client review, Delivery), studio owners, planned duration, planned start and end (computed), actual start and end, status, completion rule (Studio, Client or Both), expected deliverables, and a "runs in parallel with previous" flag.

**Milestone statuses:** Not started → In progress → Internal check (optional, Design Head) → With client → Changes requested → back to In progress, or → Done. A milestone can also be Blocked: waiting on client.

### 5.3 Who marks a milestone complete

- **Studio:** the assigned artist or the Design Head clicks "Mark done". Used for internal work such as rendering.
- **Client:** the Client Owner or active project backup approves the shared version on the Review page. Used for review gates.
- **Both:** the studio clicks "Ready", then the client clicks "Confirm". Both ticks show on the milestone. Used for brief lock and final delivery.

Start each eligible successor after all its prerequisites complete. A parallel group starts together when its preceding group completes. The next sequential group waits for all members of the parallel group. Notify owners once.

### 5.4 Editing rules

- Not-started milestones can be edited freely by the Design Head or Admin.
- The milestone in progress can change its duration and owners, not its type.
- Done milestones are locked. Reopening needs the Design Head, a reason, and is written to the activity log.
- An edit that moves the final due date later is a **Timeline change request**. It needs client approval before it applies. An earlier forecast applies immediately. Changes to a signed contractual date require Owner agreement except for automatic eligible client waits and holds.
- v1 dependencies are sequential (finish-to-start). The parallel flag lets two milestones overlap, e.g. look-dev during modeling.

### 5.5 The delivery clock

**Contract date.** Lock a snapshot of contracted working days, calendar version, included deliverables, response window, round policy, payment rules and approval actors. Defaults are Mon–Sat, 09:00–17:00 Asia/Kolkata with recorded holidays. The lock date is day zero. Count contracted workdays starting on the next eligible date. The original due date is a date, fixed at lock. Display that studio date unchanged worldwide. Convert activity timestamps to viewer time.

**Forecast.** Sequential groups take the longest remaining work in each parallel group. Add the remaining group durations on the working calendar from the current work instant. A duration change updates the forecast. A later contractual date from studio work requires an approved timeline change. At forecast ≤ current due show On track, at one working date late show At risk, beyond that show Delayed. Show forecast separately from the current contractual date.

**Client waits and holds.** A review has eight studio working hours by default, starting at share or the next open minute. Missing required inputs may block immediately after lock. Before lock there is no delivery-clock shift. Derive incremental completion impact by comparing the dependency schedule with and without the client interval under the same remaining-work assumptions. If the parallel branch has slack, consume slack first. Union overlapping delay intervals that impact final delivery, including eligible holds, at working-minute granularity. Use both cause records but charge each minute once. Accumulate residual minutes across intervals. For whole-date due display start at 17:00 on the baseline date and add net qualifying minutes on the frozen calendar, so any positive remainder advances to the next eligible date. Show the exact working hours and cause. Approved scope changes add the agreed time once. Never apply the same wait to an already adjusted baseline a second time.

**Holds.** Record start, end, reason and actor. While on hold pause scheduling, review timers and reminders. Resume with the remaining allowance. Exclude hold time from simultaneous wait accounting. System-attributed studio lateness changes forecast and health only. Show Client for outstanding client decisions or missing client inputs, Studio for studio work, and On hold while paused. The event log must reconstruct the dates.

## 6. Feedback and revision rounds

Feedback is pinned to a frame or a point, held as a draft on the client side, and submitted as one numbered round. Only a submitted round that requests changes uses up one of the 3 included rounds.

### 6.1 Objects

- **Version.** Every upload to a review milestone creates V1, V2, V3… numbered per milestone. Artists upload as Internal. The Design Head or Admin can "Share with client", which is the internal quality check.
- **Comment.** Anchored to a video frame (frame number and fps, shown as HH:MM:SS:FF), an image pin (x and y as % of the image), or the whole version. Has text, optional attachments (reference image), author, and status.
- **Round.** A frozen set of comment revisions on one shared version submitted by the Client Owner or their active project backup. Labelled "Round 2 of 3".

### 6.2 How a round works

1. The studio shares V1 of a milestone. The milestone status becomes With client and the client response window starts.
2. Client Reviewers and the Client Owner add comments. They are **drafts**, visible only to the client side, so the studio never acts on unconsolidated feedback.
3. The Client Owner reviews the drafts, edits or deletes conflicting ones, then chooses one of two actions:
   - **Approve** — the milestone is done. No round is used.
   - **Submit round** — a confirmation shows "This uses round 2 of 3". The milestone moves to Changes requested.
4. The Design Head assigns each comment to an artist. Artists see a "My fixes" list.
5. When uploading V2, the artist ticks which comments it resolves. The client then sees "8 of 9 changes addressed", with each comment linked to the frame in both versions.
6. The Owner or active backup approves V2 or submits the next round. Approving with drafts requires explicit confirmation that archives those drafts privately. Submission requires the client to resolve or remove manually flagged conflicts.

### 6.3 Fairness rules

These rules keep the round count honest for both sides.

- **Reopened items are free.** If the client reopens a comment the studio marked resolved, it remains linked to the original anchor until explicitly mapped to a new version. A round that contains only reopened items does not count.
- **Studio errors can be waived.** The Design Head can mark a round "Not counted: studio error" with a reason. The client sees it as a waived round.
- **Questions are not rounds.** The studio can mark a comment "Needs clarification". The client answers in the comment thread without submitting a round.
- **Out-of-scope asks become change requests.** The Design Head can tag a comment "Out of scope" (a new shot, a new format, a changed product). It leaves the round and becomes a priced change request on the Billing tab. If no in-scope comments are left, the round does not count.
- **Draft reminders.** If drafts stay unsubmitted for 4 working hours, the Client Owner and backup approver are reminded. The response window keeps running.
- **Feedback from outside is logged, not lost.** If a client sends feedback on WhatsApp or a call, sales or the Design Head records attributed suggestions "on behalf of" the client, tagged with the source. It still goes through a round. Staff may create an attributed suggestion in a client inbox and see only its dispatch receipt. Only the client can edit it as a private draft and confirm its inclusion.

### 6.4 When the included rounds run out

- At exhausted allowance, permit approval, clarification and reopen-only submissions for free. New in-scope changes require an approved extra-round request. For mixed feedback offer to submit only the free items and preserve the remaining drafts.
- The request becomes a **Change request (extra round)** on the Billing tab, with a notice in the Client thread. Sales adds the price and any days added.
- When the Client Owner approves it, round 4 becomes available and the timeline adds the agreed days once. The design head is notified.
- The round policy is configurable per project: one shared pool (default, 3 per project) or a number per review milestone.

Record submission ordinal separately from counted allowance. Freeze version, file anchors, comment revision IDs and submitter. Recompute usage from submissions and explicit adjustments. Lock the allowance pool and current version transactionally. Repeated commands with the same key return the first result. If two different commands decide the same review cycle, only the first commits. On stale drafts, show what changed and obtain fresh confirmation. While drafts exist, replacing a shared version requires an explicit supersession. Preserve old drafts for client reference and require explicit carry-forward to the new version. Never auto-place a pin on a different frame or image. Manual conflict flags are sufficient for the pilot.

### 6.5 Viewer requirements

- **Video:** frame stepping with , and . keys, play and pause with space, loop a range, comment markers on the scrub bar, playback speed 0.5x to 2x, H.264 1080p proxy for playback, original download when allowed.
- **Images:** numbered pins, fit and 100% zoom, a filmstrip when a version holds several images.
- **Comment statuses:** Draft (client only) → Open → In progress → Resolved → Verified, or Reopened.
- **Later (Phase 2):** drawing on frames, side-by-side and wipe compare of two versions.

## 7. Timeline graph

The timeline is one horizontal "pipeline line" drawn to scale from brief lock to the due date. An orange line fills as milestones complete, so anyone can read progress, delay and who it is waiting on in one glance.

### 7.1 Layers, bottom to top

| Layer | What it shows | Visual |
| --- | --- | --- |
| Date axis | Calendar days from brief lock to due date | Tick per day, date label every day on desktop, every 2–3 days on small screens. Non-working days as faint shaded columns |
| Planned track | The full planned path | 2 px line in the border colour |
| Progress fill | Work completed so far | 4 px orange (#E26F26) line up to the last completed milestone, then a striped orange segment through the current one |
| Client-wait segments | Days the project waited on the client | Periwinkle hatched block on the track, labelled e.g. "+2d client review" |
| Milestone nodes | Each milestone at its actual end (done) or projected end (not done) | 16 px circles, states below |
| Planned ghost | Where a milestone was planned, if it moved 1 day or more | 6 px hollow dot joined to the node by a dotted line |
| Round badges | Where a feedback round was submitted | Small "R1", "R2" pills under the node |
| Today | The current day | Vertical dashed line labelled "Today" |
| Due flag | Current due date; the original one as a ghost if it shifted | Flag at the end of the track, with the reason for the shift |

### 7.2 Node states

| State | Look | Label under node |
| --- | --- | --- |
| Done | Filled orange, white check | Name + completed date |
| In progress | Orange ring, soft pulse | Name + "Due Nov 28" |
| With client | Periwinkle ring, client icon | Name + "Waiting on client · 6h left" |
| Changes requested | Orange ring with a round badge | Name + "Round 2 in progress" |
| Blocked | Taupe ring, hatched | Name + "Waiting on CAD file" |
| Late | Red ring | Name + "1 day late" |
| Not started | Hollow grey ring | Name + planned date |

Colour is never the only signal: each state also has an icon and a text label.

### 7.3 Interaction

- Hover or tap a node: popover with planned vs actual dates, owners, number of versions, rounds used, and an "Open review" button.
- Click a client-wait segment: shows which milestone waited, from when to when.
- Drag is not supported on the graph. Dates change in the milestone list under it, which keeps the graph a read-only truth both sides trust.
- Below 768 px wide, the horizontal line becomes a vertical stepper with the same states.

### 7.4 Other places it appears

- **Mini pipeline** on every Projects row: one dot per milestone joined by a line, same state colours, 140 px wide, with the current milestone name beside it.
- **Gantt view** (studio only, Phase 1.1): one bar per milestone, planned vs actual, grouped by artist, to plan team load across projects.

### 7.5 Data contract

`GET /projects/:id/timeline` returns: `briefLockedAt`, `originalDueDate`, `currentDueDate`, `today` (in studio time zone), `workingCalendar`, `milestones[]` (id, name, order, type, status, plannedStart, plannedEnd, actualStart, actualEnd, projectedEnd, owners, versionCount, rounds\[\]), and `clientWaitSegments[]` (milestoneId, start, end, reason). Also return contractedDays, calendarVersion, holdSegments, approvedDateAdjustments, netCriticalDelayMinutes and projectedFinish. Supply both the remaining work and the critical/slack context for producer explanations. Redact owners and counts per viewer. Build it as a React + SVG component with `d3-scale` for the time axis. No charting library is needed.

## 8. Sales handoff, revenue and payments

Client talks before confirmation stay on email, WhatsApp and calls; sales records only the outcomes. From the moment a deal is won, its value, payment schedule, invoices and payments live on the project, and the Design Head is notified within a minute.

### 8.1 What happens where

| Step | Where it happens | What Pipeline records |
| --- | --- | --- |
| Enquiry | WhatsApp, email, calls | Optional Lead: client, project name, deliverable type, expected value |
| Quote and negotiation | Email (quote PDF), calls | Quote value, currency, date sent, the quote PDF |
| Confirmation | Email, WhatsApp, signed quote or PO | Won: proof file, PO number, agreed terms, payment schedule |
| Production, from kickoff | Pipeline | Brief, files, versions, feedback, messages, approvals |
| Invoicing and payment | Accounting tool, bank, UPI | Invoice number, amounts, PDF, payments received, TDS deducted |

### 8.2 Logging a confirmed deal

Sales or Admin fills one "Log confirmed deal" form:

- **Client:** company, Client Owner, reviewers, billing contact email.
- **Project:** campaign tag if applicable, client target date and a deliverable list. Each item has ID, media type, length or still count, aspect ratio, resolution, formats and acceptance criteria. Scope one film per project with linked cutdowns/exports. Link reviews, changes, final files and creative approvals to deliverable IDs.
- **Terms:** value before tax, currency (INR or USD), tax treatment (set per client with the accountant), included rounds (default 3), delivery in working days (default 12), client response window (default 1 working day), price of an extra round.
- **Payment schedule** from a template: 50/50, 100% advance, 40/40/20 or custom. Each part has a % and a trigger: on confirmation, on brief lock, on approval of a milestone, on final delivery, or N days after delivery.
- **Proof:** attach written evidence and PO reference where available. For call-only wins, save a dated note and flag missing written proof. Allow direct creation at Won.
- **Client rules**, remembered for the next project: "Advance needed before brief lock" and "Finals locked until fully paid". Both are on by default for a new client.

Saving moves the project to Won, notifies the Design Head and Admin (in-app, email, WhatsApp), and adds it to "Ready to kick off".

**Deal notes** hold sales context such as negotiation history and price sensitivity. Only the Admin, Sales and the Design Head see them. They are kept out of the project's Internal thread, which artists read.

### 8.3 Invoices

- When a schedule trigger fires (e.g. final delivery approved), Pipeline creates an invoice draft and gives Sales a "Raise invoice" task.
- In v1 the legal tax invoice is issued in the accounting tool, which keeps GST numbering and compliance there. Sales records the invoice number, date, due date, amount, tax and total, and uploads the PDF. Phase 1.1 syncs with Zoho Books so this becomes one click.
- Statuses: Draft → Sent → Partly paid → Paid. Overdue when past the due date. Void, with a reason.
- A sent invoice is emailed to the client’s designated billing contact and shows only to an active Owner of that project on the client Billing tab.

### 8.4 Receipts, adjustments and reporting

Record invoice, currency, date, cash credited, TDS, bank reference and optional INR bank credit on a USD receipt. Use integer minor units. Allocate credits, approved write-offs or reversals to a specific invoice/obligation with actor, reason, effective date and original reference. A posted invoice settles when its face value is covered by cash, TDS and approved non-cash adjustments, net of reversals. Reject excess allocations, keep excess unapplied as a client credit until allocated. Enforce currency match. Never delete posted money. Voiding an invoice removes its allocation and returns its obligation to unbilled unless a separately authorised credit cancels the debt.

Account for each agreed installment and approved billable change as an obligation. Generate an invoice draft once per trigger. Allocations support several obligations on one invoice and split billing. Schedule percentages total 100%, allocate residual rounding to the final installment. Preserve the before-tax agreed value and track actual invoice tax separately. Require full agreed principal billed or formally credited, and its issued invoice totals including tax settled before marking an obligation settled. A draft is never evidence of issuance.

Use studio-local inclusive reporting dates. For the demo, the as-of date is 24 November 2026 and the period starts 1 November. Booked sums pre-tax confirmed values by won date. Approved changes are a separately identified delta by approval date. Invoiced uses issued tax-inclusive face values by issue date net of effective voids. Cash and TDS are separate receipt flows. Settled shows the sum of receipt and authorised adjustment flows, with a breakdown. Outstanding is the unallocated open invoice balance as of cutoff, overdue is its subset with due date strictly earlier. Unbilled contracted amounts appear separately. Do not mix currencies. An empty or incomplete obligation schedule fails the locked financial gate even when no invoice is unpaid. CSV uses currency, minor units and explicit dates; refunds and reversals carry signs. Accounting software is authoritative for legal invoice numbers and tax.

### 8.5 Change requests

One card type covers anything that changes money, scope or dates after confirmation.

| Type | Raised by | Approved by | On approval |
| --- | --- | --- | --- |
| Extra round | Client asks after exhausting the signed allowance; Sales prices it | Client Owner | Round allowance +1, agreed days added, amount added to the next invoice or a new one |
| Out-of-scope ask | Design Head tags a comment; Sales prices it | Client Owner | Work added to a milestone or as a new one; billed as above |
| Timeline change | Design Head | Client Owner | Due date moves; the reason shows on the timeline |

Change requests live on the Billing tab, with a notice in the Client thread. The Client Owner sees prices; reviewers only see "Change request pending".

### 8.6 Advance, creative approval and release

- **Brief lock.** Require the advance obligation to be fully settled when the signed project rule requires an advance. An explicit one-off Sales/Admin advance override can unblock brief lock. Persist actor, reason and date. It neither settles the obligation nor permits master release.
- **Creative decision.** Client Owner or project backup approves the watermarked proof for each contracted deliverable. Final approval can trigger invoicing without requiring access to original masters. On last creative approval, move the project to Delivered.
- **Client master release.** Require active project membership, creative approval for the requested deliverable, and, when the payment gate is enabled, all project release-required installments and approved changes represented and settled. Include outstanding obligations even when there is no invoice, all existing invoices are paid, or a bill has been voided. For standard locked projects every obligation is release-required. Explicit credit terms may designate a later obligation as post-release in the accepted deal.
- **Early release.** Only Admin/Sales may override the payment gate for specified deliverables, with reason, actor, time and audit. This never overrides creative approval or membership and never cancels the debt. When financial locking is off, creative approval is still required. Closing always requires all obligations settled. Reversals reopen affected receivables and can reopen Closed to Delivered. Block new client master requests on any resulting debt unless an applicable explicit override is in force. Previously downloaded copies cannot be recalled.
- **Files.** During production, authorised studio users can access only the assets allowed by §10.4. For clients issue only watermarked review renditions while the gate is locked. Master delivery checks current authority and release on every request, including new byte-range requests. A forwarded portal URL requires its own authenticated session. Audit each logical download.

### 8.7 Approvals inside the portal

- **Brief lock** (Design Head raises, Client Owner confirms). It restates included rounds, response window, delivery days and the client-wait rule. Because the quote was agreed outside the portal, this click is the client's written acceptance of those rules.
- **Change requests** (8.5).
- **Final delivery** (raised by the system on the last milestone, approved by the Client Owner or active backup).

Statuses: Pending → Approved, Declined (with a reason), Withdrawn, or Expired.

### 8.8 What the Design Head sees on a new deal

- A notification within 1 minute: "Meera confirmed 'Ceiling fan hero film' for Northwind Fans. Accept and assign team."
- A "Ready to kick off" card on the Projects page, which turns amber after 4 working hours.
- The deal's scope, rounds, delivery days, the client's target date, that proof is on file, deal notes and advance status. No amounts and no PO file, since it shows prices.

## 9. Notifications

Notifications push the next action to whoever holds it. WhatsApp (WA, via the WhatsApp Business API) ships in the MVP alongside in-app and email, because clients live on WhatsApp and a link there is the fastest way into a review. Business verification and message-template approval with Meta take time, so start them in week 1.

| Event | Notified | Channels | When |
| --- | --- | --- | --- |
| Deal logged as won | Design Head, Admin | In-app, email, WA | Instant |
| Project accepted, client invited | Client Owner (invite); assigned artists | Email and WA (client); in-app (artists) | Instant |
| Brief item missing or advance pending | Client Owner | Email, WA | Daily until done |
| Version shared with client | Client Owner, Client Reviewers | In-app, email, WA | Instant |
| Drafts unsubmitted for 4 working hours | Client Owner, backup approver | WA, email | Once |
| Review window ending | Client Owner | Email, WA | 4 working hours before it ends |
| Review window passed | Client Owner, Sales | In-app, email | At expiry, then daily |
| Round submitted | Design Head, assigned artists | In-app, email | Instant |
| Comment assigned to me | Artist | In-app | Instant |
| Comment tagged out of scope | Sales | In-app, email | Instant |
| Change request waiting on me | Client Owner | In-app, email, WA | Instant, reminder after 24 h |
| Milestone completed | All project members | In-app (client: daily digest) | Instant |
| Milestone passes its planned end | Design Head, milestone owners | In-app, email | At planned end |
| Health changes to At risk or Delayed | Design Head, Sales | In-app, email | On change |
| Invoice trigger reached | Sales / Accounts | In-app, email | Instant |
| Invoice sent | Client billing contact, Client Owner | Email | Instant |
| Invoice due soon or overdue | Sales / Accounts | In-app, email | 3 days before, on the due date, then weekly |
| Payment recorded | Sales, Admin; Design Head when it unblocks brief lock or finals | In-app | Instant |
| Finals released | Client Owner | Email, WA | Instant |
| @mention | Mentioned person | In-app; email if unread for 15 min | — |
| New thread message | Thread members | In-app; email if unread for 30 min, batched | — |
| Daily digest | Client Owner, Design Head; Sales gets dues | Email | 9:00 in the reader's time zone |

- Studio staff links use Workspace sign-in. Invited clients and freelancers can use single-use 15-minute email sign-in links with a validated internal return route. The billing-only contact receives an issued invoice through the agreed invoice email delivery method, without a login token or project access. WA requires recorded opt-in, honours opt-outs and never authenticates a forwarded link. On delivery failure, record the cause and fall back to email for the intended recipient.
- Users can mute categories per channel and set quiet hours. Preserve essential approval and deadline notices in-app. WhatsApp opt-out always wins.
- Sender: a studio address such as projects@xperie.nz, with the project name in the subject line.

**WhatsApp links never sign anyone in.** WhatsApp messages get forwarded, so a link there opens the right page but needs a session. Without one, the client signs in with one tap by email.

## 10. Users, roles and permissions

Everyone sees only what their job needs, and the API enforces it, not the screen. Artists see only the projects they are assigned to, from kickoff on. They never see prospects, deal values, invoices or revenue, and no setting can grant them these.

### 10.1 Role model

- **Studio roles**, set by the Admin: Admin, Sales / Accounts, Design Head, Artist. Allow a single studio role or Admin + Sales. Reject all other combinations on invite/update in the pilot, including Artist + Sales and Design Head + Sales. Reject mixed studio/client identities. Admin alone can record and void payments.
- **Freelance artists** are Artists with an access end date. Access stops automatically that day.
- **Client roles**, per active project membership within one client company. An invited Reviewer can be the named project backup for creative approvals and round submission only. Brief lock and priced or timeline changes require the Owner. An invited person gains access only on acceptance.
- **Project membership** decides which projects an Artist or client user sees. Artists become members when the Design Head assigns them at kickoff or later.
- **Capabilities.** Each role is a fixed bundle of capabilities such as `prospects.view`, `money.view`, `revenue.view` and `users.manage`. The Admin can switch a few optional ones per role (10.3); sensitive ones are locked to roles.

### 10.2 Who can see what

| Data | Admin | Sales / Accounts | Design Head | Artist | Client Owner | Client Reviewer |
| --- | --- | --- | --- | --- | --- | --- |
| Prospects: leads, quoted and lost deals | All | All | Names, scope and dates, no amounts (optional, on by default) | Never | Never | Never |
| Won deals before kickoff | All | All | All, no amounts | Never | Never | Never |
| Projects from kickoff on | All | All | All | Assigned only | Member projects | Invited only |
| Deal values, invoices, payments, Revenue tab | ✓ | ✓ | Status only ("Advance received") | Never | Issued invoices and priced changes on member projects | Never |
| Commercial documents (PO, quote PDF, confirmation proof) | ✓ | ✓ | "Proof on file" only | Never | Never | Never |
| Deal notes (sales context, negotiation) | ✓ | ✓ | ✓ | Never | Never | Never |
| Client contact email and phone | ✓ | ✓ | ✓ | Never (names only) | Own profile and invited project participants only | Own profile and invited project participants only |
| Internal thread | ✓ | ✓ | ✓ | Assigned projects | Never | Never |
| Client thread and shared versions | ✓ | ✓ | ✓ | Assigned projects | Member projects | Invited only |
| Team load and others' assignments | ✓ | — | ✓ | Own work only | Never | Never |
| Activity feed | Studio-visible events | Studio-visible, no draft events | Production and status events | Assigned production events, no money events | Client-safe events | Client-safe events |
| Users, audit log, settings | ✓ | — | — | — | — | — |

"Never" is enforced in the API and cannot be switched on by any setting.

### 10.3 Optional and locked capabilities

| Capability | Default | Can be given to | Locked for |
| --- | --- | --- | --- |
| See prospects without amounts | On for Design Head | Design Head | Artist, client roles |
| See project values | Finance only | Admin, Sales | Design Head, Artist, client roles |
| Download final masters | On for Artist | Artist | — |
| See other artists' load | Admin, Design Head only | Fixed | Artist, Sales, client roles |
| Record invoices and payments | Admin and Sales | Fixed | All other roles |
| Manage users and roles | Admin only | — | All other roles |

To give someone a locked capability, the Admin changes their role. Role changes are logged, and the person is notified.

### 10.4 What each role can do

| Action | Admin | Sales / Accounts | Design Head | Artist | Client Owner | Client Reviewer |
| --- | --- | --- | --- | --- | --- | --- |
| Log leads, quotes and confirmed deals | ✓ | ✓ | — | — | — | — |
| Record invoices and payments, void amounts | ✓ | ✓ | — | — | — | — |
| Price change requests | ✓ | ✓ | — | — | — | — |
| Approve change requests | — | — | — | — | ✓ | — |
| Accept project, assign team | ✓ | — | ✓ | — | — | — |
| Edit milestones and dates | ✓ | — | ✓ | — | — | — |
| Upload brief files | ✓ | ✓ | ✓ | — | ✓ | ✓ |
| Raise / confirm brief lock | — | — | Raise | — | Confirm | — |
| Upload versions (internal) | ✓ | — | ✓ | ✓ | — | — |
| Share a version with the client | ✓ | — | ✓ | — | — | — |
| Comment on versions | ✓ | ✓ | ✓ | ✓ | Draft | Draft |
| Submit a round, approve a milestone | — | — | — | — | ✓ | Backup approver only |
| Assign and resolve comments | ✓ | — | ✓ | Resolve own | — | — |
| Tag out of scope, waive a round | ✓ | — | ✓ | — | — | — |
| Mark a studio milestone done | ✓ | — | ✓ | Own | — | — |
| Release finals early | ✓ | ✓ | — | — | — | — |
| Download finals | ✓ | ✓ | ✓ | Optional, on | After release | After release |
| Invite client colleagues, name a backup approver | ✓ | ✓ | ✓ | — | ✓ | — |
| Invite, change or deactivate studio users | ✓ | — | — | — | — | — |
| Manage templates, calendar, client rules | ✓ | — | — | — | — | — |

### 10.5 User management

- **Invite studio users.** The Admin enters name, email, roles and, for freelancers, an access end date. Staff sign in with Google on the studio domain; freelancers by email link. Invites expire after 7 days.
- **Invite client users.** The Design Head or Sales invites the Client Owner and reviewers at kickoff. Later, the Client Owner can invite reviewers only to a project where they have an active Owner membership. Never infer access from a matching company or email domain.
- **Change a role.** Admin only. It takes effect at once: open sessions reload with the new permissions, and the person is notified.
- **Assign to projects.** The Design Head adds or removes artists per project. Removal hides the project at once; past comments and uploads stay.
- **Deactivate.** The Admin (studio users), or the Client Owner or Sales (client users). Sessions end immediately and sign-in is blocked. Before confirming, the Admin reassigns the person's open milestones, comments and approvals. History keeps their name marked "(deactivated)". Retain a stable audit actor ID. Apply a documented pseudonymisation/deletion workflow for personal identifiers, with scoped retention exceptions reviewed by the studio.
- **Freelancer end date.** Access ends automatically at the end of that day. The Admin is reminded 3 days before.
- **Always one Admin.** The last Admin cannot be removed or downgraded. Two Admins are recommended.
- **Access review.** Settings lists every user with roles, projects, last active date and end date. The Admin gets a monthly reminder to review it.
- **Preview as.** The Admin can open any page as a chosen person, read-only, to check what they see. Every preview is logged.

### 10.6 How it is enforced

- **One policy module.** Every endpoint asks a single function, `can(user, action, resource)`, and lists data only through scoped queries such as `visibleProjects(user)`. No endpoint reads the projects, deals or invoices tables directly.
- **Database as a second lock.** Postgres row-level security on projects, deals, invoices, payments, threads and files, keyed on the signed-in user.
- **Fields removed, not hidden.** Responses are built per role. An Artist's project response has no value, invoice, payment or client contact fields at all, so nothing shows in browser developer tools.
- **Prospects kept apart.** Authorise optional prospect visibility independently of mandatory Design Head access to Won handoffs. Apply stage and membership restrictions on every list.
- **Side doors closed.** The same rules apply to search and typeahead, @mention suggestions (that project's members only), notifications, emails and digests, activity feeds, counts on the Projects page, real-time channels, CSV exports, signed file URLs, and URLs typed by hand.
- **Not found, not forbidden.** Anything a user cannot see answers "not found", so even its existence is hidden.

### 10.7 Acceptance tests

- An automated suite calls every endpoint as each role against seed data (prospects, a won deal, active projects, invoices) and fails the build on any unexpected allow.
- As an Artist: the Projects page lists only assigned projects; searching a prospect's or an unassigned project's client returns nothing; the Revenue URL answers not found; no response contains value, invoice, payment or client contact fields.
- As a Client Reviewer: no internal threads, internal versions, amounts or another company's data reach the browser.
- Removing an artist from a project hides it on their next page load. Deactivating a user ends their sessions within 1 minute.

## 11. Data model

The following entities and additional relationships below form the v1 logical model. Migrate by working feature slice. Money is stored as integers in minor units (paise, cents) with a currency code, never as floats. Tenant-owned rows carry `studio_id` so the product can serve other studios later without a migration. Health, ball-in-court and rounds used are computed, not stored, except for a cached copy refreshed on each event.

| Entity | Key fields | Notes |
| --- | --- | --- |
| Studio | id, name, timezone, working\_days, holidays\[\] | Tenant root. Default timezone Asia/Kolkata |
| User | id, name, email, phone, avatar\_url, side (studio, client), client\_company\_id, notification\_prefs | Clients sign in by magic link; studio by Google |
| ClientCompany | id, name, logo\_url, billing\_contact\_email, gstin, default\_currency, tax\_treatment, advance\_required, finals\_locked\_until\_paid | Client rules carry to the next project |
| Project | id, code, name, client\_company\_id, stage (lead, quoted, won, lost, kickoff, in\_production, delivered, closed, on\_hold, cancelled), sales\_owner\_id, deliverable\_type, value\_minor, currency, quote\_sent\_at, won\_at, lost\_reason, po\_number, extra\_round\_price\_minor, included\_rounds, round\_policy, response\_window\_hours, brief\_locked\_at, original\_due\_date, current\_due\_date, on\_hold\_since | Code format e.g. XP-2611-014. Lead and Quoted rows are studio-only |
| ProjectMember | project\_id, user\_id, role, is\_backup\_approver | Role per project |
| MilestoneTemplate, TemplateItem | name, items (name, type, days, completion\_rule, order) | Edited by Admin |
| Milestone | id, project\_id, order, name, type, status, duration\_days, parallel\_with\_prev, completion\_rule, planned\_start, planned\_end, actual\_start, actual\_end | Owners in MilestoneOwner (milestone\_id, user\_id) |
| FileAsset | id, project\_id, section (brief, wip, final, commercial), milestone\_id, storage\_key, filename, mime, size\_bytes, checksum, status, required\_item\_key | Commercial files are finance-roles only |
| Version | id, milestone\_id, number, visibility (internal, shared), shared\_at, shared\_by, proxy\_status, notes | Has many FileAssets |
| Comment | id, version\_id, author\_id, source (app, whatsapp, email, call), on\_behalf\_of, anchor\_type (frame, pin, general), frame, fps, x\_pct, y\_pct, body, status, round\_id, assignee\_id, out\_of\_scope, change\_request\_id, resolved\_in\_version\_id, parent\_id | Replies via parent\_id |
| Round | id, project\_id, milestone\_id, version\_id, number, submitted\_by, submitted\_at, counted, waived\_reason | counted = false when waived, reopen-only or emptied by out-of-scope tags |
| Thread | id, project\_id, kind (client, internal) | Two per project, created at kickoff |
| Message | id, thread\_id, author\_id, body, attachments, approval\_id, created\_at, edited\_at | Approval cards are messages with approval\_id |
| Approval | id, project\_id, type (brief\_lock, change\_request, final\_delivery), status, requested\_by, decided\_by, decided\_at, decision\_note, terms\_snapshot, expires\_at | Immutable once decided; terms\_snapshot keeps what the client accepted |
| ChangeRequest | id, project\_id, type (extra\_round, out\_of\_scope, timeline), amount\_minor, currency, days\_impact, status, approval\_id, invoice\_id | Linked comments via Comment.change\_request\_id |
| PaymentScheduleItem | id, project\_id, label, percent, amount\_minor, trigger (on\_won, on\_brief\_lock, on\_milestone, on\_delivery, days\_after\_delivery), trigger\_milestone\_id, trigger\_days, invoice\_id | Drives invoice drafts |
| Invoice | id, project\_id, number, issue\_date, due\_date, currency, subtotal\_minor, tax\_minor, total\_minor, status, pdf\_file\_id, external\_ref, void\_reason | external\_ref = Zoho Books id in Phase 1.1 |
| Payment | id, invoice\_id, received\_on, amount\_minor, tds\_minor, mode, reference, inr\_amount\_minor, recorded\_by | inr\_amount\_minor holds the credited INR for USD invoices |
| ClientWaitSegment | id, milestone\_id, start, end, reason (review, input) | Drives the due-date shift |
| ActivityEvent | id, project\_id, actor\_id, verb, object\_type, object\_id, data, created\_at | Append-only audit log, money changes included |
| Notification | id, user\_id, event\_type, project\_id, payload, read\_at, channels\_sent | One row per recipient and event |

Access tables (section 10):

| Entity | Key fields | Notes |
| --- | --- | --- |
| StudioMembership | user\_id, roles\[\], is\_freelance, access\_ends\_on, status (invited, active, deactivated), last\_active\_at, deactivated\_by | A person can hold several roles |
| CapabilitySetting | role, capability, enabled, changed\_by, changed\_at | Only optional capabilities are stored; locked ones live in code |
| Invitation | email, side, roles\[\], client\_company\_id, project\_id, invited\_by, expires\_at, accepted\_at | Expires after 7 days |
| DealNote | id, project\_id, author\_id, body, created\_at | Admin, Sales and Design Head only |

### 11.1 Required relationships and constraints

| Entity or change | Minimum persistent fields and integrity |
| --- | --- |
| Deliverable and campaign | Project, campaign key, technical spec, versioned scope, approval, released assets. Frozen brief includes signed deliverable IDs, calendar, commercial terms and project gate flags. Use separate authorised projections of snapshots. |
| Calendar and work | Calendar version, weekday hours, holiday exceptions, hold intervals, dependency groups, dated artist allocations in minutes, critical-delay intervals and approved date adjustments. |
| Versions and files | Explicit VersionAsset joins, source file ID on every pin/frame, rational frame-rate or source-frame map, normalised coordinates, source and target anchor for each fix. Unique version number per milestone. |
| Review history | Immutable submitted comment revisions, submitting actor, review cycle, ordinal and adjustment ledger. Unique decision per review cycle, scoped quota lock and unique idempotency key. |
| Financial obligations | Schedule lines and approved changes with amount, currency, release flag and trigger. Invoice allocations, receipt allocations, credit, reversal, write-off and override records with effective dates. Enforce project/tenant/currency consistency. |
| File processing | Upload session and parts, checksum, expiry, rendition jobs and watermark state, retry and cleanup status. Bind every file operation to an authorised user and the project. |
| Events and delivery | Transactional outbox with unique event ID, retry state, consumer delivery keys, consent history and send attempts. Keep private draft activity out of studio audit projections and all studio digests. |

Keep the raw audit stream restricted. Include the studio ID in cross-entity foreign keys and uniqueness scopes. Keep permission policy in the application and database. Verify session context on pooled connections and job execution.

## 12. Architecture, stack and API

One TypeScript monorepo on Next.js, Postgres and object storage, with a background job runner for video and notifications. The xperie.nz site already runs on Next.js, so the team can reuse skills and fonts. The stack below is a recommendation; swap any equivalent.

| Layer | Recommendation | Why |
| --- | --- | --- |
| Web app | Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui on Radix, TanStack Query | Fast to build, accessible primitives, easy to theme with the tokens in section 14 |
| API | Next.js route handlers with tRPC or REST, Zod validation | One codebase, typed end to end |
| Database | Postgres (Supabase or Neon, Mumbai region) with Drizzle ORM | Relational data, row-level access checks, money in integer minor units |
| Auth | Magic link for clients; Google sign-in for the studio domain | Clients never manage passwords |
| File storage | Regional S3 in Mumbai as the pilot default; resumable multipart uploads with Uppy and presigned URLs | CAD files and masters run to many GB |
| Video proxies | A Mumbai ffmpeg worker by default, or an evaluated provider meeting the same processing-location requirements, producing 1080p H.264 with a short GOP (keyframe every 12 frames) | Smooth review playback and reliable frame stepping |
| Image previews | sharp for JPG, PNG and TIFF; EXR and PSD previews in Phase 2 | Fast thumbnails |
| Real time | Supabase Realtime, Pusher or Ably | Messages and live status updates |
| Jobs | Inngest or BullMQ on Redis | Transcoding, reminders, digests, clock recalculation, invoice triggers |
| Email | Resend or Postmark | Reliable delivery, templated emails |
| WhatsApp (MVP) | Meta Cloud API through a provider such as Gupshup, Interakt or Twilio | Pre-approved templates with deep links into the portal |
| Accounting sync (Phase 1.1) | Zoho Books API; CSV export for Tally | Invoices and payments entered once |
| Monitoring | Sentry for errors, PostHog for product analytics | Measure the success metrics in section 2 |

### 12.1 Domain events

In the same transaction as each decision write an immutable event and an outbox record. Deduplicate each consumer by event ID, recipient and channel. Recheck audience, memberships and preferences at dispatch. Private client draft events never trigger studio-visible activity. Recompute affected projections only. Support retry and dead-letter replay.

`deal.lead_created`, `deal.quoted`, `deal.won`, `deal.lost`, `project.accepted`, `client.invited`, `brief.lock_requested`, `brief.locked`, `version.uploaded`, `version.shared`, `comment.created`, `comment.out_of_scope`, `comment.resolved`, `round.submitted`, `round.waived`, `milestone.started`, `milestone.completed`, `milestone.late`, `client_wait.started`, `client_wait.ended`, `project.health_changed`, `change_request.raised`, `change_request.decided`, `invoice.trigger_reached`, `invoice.recorded`, `invoice.overdue`, `payment.recorded`, `finals.released`.

### 12.2 API surface (v1)

```
Auth        POST /auth/magic-link        GET /me
Deals       POST /deals (lead, quoted or direct won with terms)  PATCH /deals/:id
            POST /deals/:id/won (terms, schedule, proof)   POST /deals/:id/lost
Projects    GET /projects?stage=&client=&health=     GET /projects/:id   PATCH /projects/:id
            POST /projects/:id/accept (team, template, invite client)   POST /projects/:id/hold
Timeline    GET /projects/:id/timeline
Milestones  GET|POST /projects/:id/milestones        PATCH|DELETE /milestones/:id
            POST /milestones/:id/complete            POST /milestones/:id/reorder
Files       POST /projects/:id/uploads (presign)     POST /uploads/:id/complete
            GET /projects/:id/files?section=          GET /files/:id/download
Versions    POST /milestones/:id/versions            POST /versions/:id/share
Feedback    GET|POST /versions/:id/comments          PATCH /comments/:id
            POST /comments/:id/out-of-scope          POST /versions/:id/rounds (submit)
            POST /rounds/:id/waive                   POST /versions/:id/approve
Threads     GET /projects/:id/threads                GET|POST /threads/:id/messages
Approvals   POST /projects/:id/approvals             POST /approvals/:id/decide
Billing     GET /projects/:id/billing                PUT /projects/:id/payment-schedule
            POST /projects/:id/change-requests       POST /projects/:id/invoices
            PATCH /invoices/:id   POST /invoices/:id/void   POST /invoices/:id/payments
Revenue     GET /revenue/summary?from=&to=&client=&currency=
            GET /revenue/receivables                 GET /revenue/export.csv
Notify      GET /notifications                       POST /notifications/read
Admin       GET|POST /admin/users   PATCH /admin/users/:id (roles, end date)
            POST /admin/users/:id/deactivate (with reassignments)
            GET|POST /admin/invitations   GET|PATCH /admin/capabilities
            POST /admin/preview-as/:userId (read-only, logged)
            /admin/clients  /admin/templates  /admin/calendar
Scope       GET|POST /projects/:id/deliverables     POST /projects/:id/resume
Media       GET /uploads/:id/parts   POST /uploads/:id/parts/sign   DELETE /uploads/:id
Review      POST /versions/:id/supersede   POST /comments/:id/reopen   POST /comments/:id/map-fix
Finance     POST /payments/:id/reverse   POST /invoices/:id/adjustments
Release     GET /deliverables/:id/release-status    POST /projects/:id/overrides
            GET /deliverables/:id/master (session and release checked per request)
```

## 13. Non-functional requirements

Unreleased client products are confidential, so security and file handling matter as much as speed. Client flows must work on a phone.

| Area | Requirement |
| --- | --- |
| Performance | Projects page interactive in under 1.5 s on 4G with 50 projects. Review video starts in under 2 s on a 20 Mbps line. Timeline recompute under 300 ms |
| Uploads | Files up to 20 GB from the browser. Resumable after a dropped connection, parallel parts, progress bar, checksum check. No FTP |
| Confidentiality | Private files, short-lived authorisation for review and upload parts (15 minutes maximum). No reusable client-facing bearer URLs for masters. Check the session on each new master request. Include the viewer watermark in client review renditions while locked and disable unwatermarked originals. No public share links in v1 |
| Financial data | Amounts reach only Admin, Sales / Accounts and the Client Owner’s issued invoices and priced changes on member projects, enforced in the API. Every money change is audited. Amounts are voided, never deleted |
| Access | Studio signs in with Google (2-step enforced by Google Workspace). Client magic links expire in 15 minutes; sessions last 30 days. Rate-limit magic-link requests |
| Audit | Every approval, round, status change, money change, download of finals and permission change is in the append-only activity log |
| Availability | 99.5% monthly uptime. Daily database backups with 30-day point-in-time recovery. Deleted files recoverable for 30 days |
| Data residency and privacy | Data-bearing storage and processing in India (Mumbai for primary storage). Map replicas, backups, renditions and logs. Approve external notification payloads separately. Document purpose, notices, access, retention, deletion handling and approved processors. Have the studio validate its applicable obligations before live client use |
| Retention | Work-in-progress files move to cold storage 90 days after a project closes; finals kept 1 year, both configurable. Financial records are never auto-deleted; keep them as long as the accountant requires |
| Responsive | Client flows (review, approve, upload, messages, invoices) fully usable at 375 px wide. Studio planning and revenue views designed for 1280 px and up |
| Accessibility | WCAG 2.2 AA contrast on the dark theme, full keyboard use of the Review page, honour reduced-motion settings |
| Browsers | Last two versions of Chrome, Safari (including iOS), Edge and Firefox |
| Time and currency | Instants use the viewer’s time zone. Contract dates and the delivery clock use the studio calendar. INR and USD, formatted for each (₹ 1,25,000 and $1,500) |
| Scale for v1 | 30 active projects, 200 users, about 2 TB of files a year. Design for 10x without re-architecture |

## 14. Design system (xperie.nz theme)

The app uses the xperie.nz look: a near-black warm canvas, warm grey type, one orange accent, pill-shaped buttons, and the same three typefaces. Values below were read from the live xperie.nz stylesheet on 24 Nov 2026. Additions for app states (client colour, success, warning, danger) are new and marked.

### 14.1 Colour tokens

| Token | Value | Use | Source |
| --- | --- | --- | --- |
| `--bg` | #0E0E11 | Page background | xperie.nz |
| `--surface-1` | #141418 | Cards, panels, top bar | xperie.nz |
| `--surface-2` | #1C1C21 | Inputs, popovers, raised rows | New |
| `--surface-3` | #25252B | Hover and selected rows | New |
| `--border` | rgba(255,255,255,0.08) | Dividers, card outlines | New |
| `--border-strong` | rgba(255,255,255,0.40) | Outline (secondary) pill buttons | xperie.nz |
| `--text-strong` | #FFFFFF | Headings | xperie.nz |
| `--text` | #E5E1E6 | Body text | xperie.nz |
| `--text-2` | #A8A4AB | Secondary text | xperie.nz |
| `--text-3` | #8A8590 | Meta text, placeholders | New (passes AA) |
| `--text-disabled` | #6E6A72 | Disabled only (fails AA for body text) | xperie.nz |
| `--taupe` | #B0A5A0 | Big display numerals, wordmark, blocked state | xperie.nz |
| `--accent` | #E26F26 | Primary buttons, progress line, eyebrows, "your action" | xperie.nz |
| `--accent-hover` | #F08A4B | Hover on accent | New |
| `--on-accent` | #0E0E11 | Text on orange buttons | New (6.0:1; white on orange is only 3.2:1) |
| `--client` | #8FA8FF | Anything waiting on the client | New |
| `--success` | #4CC38A | On track, approved | New |
| `--warning` | #F2B84B | At risk | New |
| `--danger` | #F2555A | Delayed, late, declined | New |
| `--light-surface` / `--ink-on-light` | #F2F2F2 / #313034 | Emails and invoice reminders | xperie.nz |

Each status colour also has a soft fill at 14% opacity for chip backgrounds. The hero's warm glow is reused once, at the top of the Projects page and the sign-in page: `radial-gradient(60% 50% at 50% 0%, rgba(226,111,38,0.10), transparent)`.

### 14.2 Typography

| Style | Font | Size / line height | Weight | Tracking |
| --- | --- | --- | --- | --- |
| Display numerals (KPIs) | Outfit | 32 / 36 | 600 | -0.03em |
| Page title | Poppins | 28 / 34 | 600 | -0.03em |
| Section title | Poppins | 20 / 28 | 600 | -0.02em |
| Card title | Poppins | 16 / 24 | 500 | -0.01em |
| Eyebrow label | Poppins | 11.5 / 16, uppercase | 600 | 0.12em, accent colour |
| Buttons, tabs, nav | Outfit | 14 / 20 | 500 | 0 |
| Body | DM Sans | 14 / 22 | 400 | 0 |
| Small and meta | DM Sans | 12 / 16 | 400 | 0 |
| Timecodes and counts | DM Sans, tabular figures | 12–14 | 500 | 0 |

Bundle the supplied font files and use `next/font/local`.

### 14.3 Shape, space and motion

- **Radius:** pill (9999 px) for buttons, chips and segmented tabs, matching xperie.nz; 16 px for cards; 12 px for inputs and popovers; 8 px for thumbnails.
- **Spacing:** 4 px base scale: 4, 8, 12, 16, 24, 32, 48, 64. Page padding 32 px on desktop, 16 px on mobile.
- **Depth:** no drop shadows on cards; surfaces step from `--bg` to `--surface-3`. Popovers only: `0 12px 32px rgba(0,0,0,0.5)`.
- **Motion:** 150–200 ms ease-out. A 2 s soft pulse on the current timeline node. Off when reduced motion is set.
- **Icons:** Lucide, 1.5 px stroke, 18 px.
- **Layout:** 64 px top bar with the orange X mark, max content width 1440 px, 12-column grid.

### 14.4 Core components

Primary pill button (orange, dark text) · Secondary pill button (transparent, 40% white outline) · Ghost button · Status chip (health, stage) · Ball-in-court chip (orange "Studio", periwinkle "Client") · Round counter (three dots, filled per round used) · Avatar stack · Segmented pill tabs · Project row with mini pipeline · Timeline graph · Milestone row · Comment card with timecode · Approval card · Money tile · Invoice row with Record-payment drawer · Upload dropzone with checklist · Thread composer · Toast.

Dark theme only in v1, as the brand is dark. Screen designs in this theme: [Pipeline by Xperienz — Screen designs](../design/README.md).

## 15. Release plan

The pilot candidate target is week nine with two full-stack developers and one designer. The live two-project pilot follows. Revise the delivery estimate after the two-week validation phase. The full-v1 plan, later releases and acceptance gates are in [the implementation plan](IMPLEMENTATION_PLAN.md).

![Implementation roadmap](diagrams/release-roadmap.png)

### Pilot release criteria

- [ ] Complete the handoff in under 3 minutes, notify the producer within 1 minute, accept and invite the intended members.
- [ ] Prove 10 GB resume, the 20 GB limit, checksum, private renditions, frame accuracy and usable 375 px review on actual phones. Record device and measured results.
- [ ] Replay parallel work, overlaps, holds, a holiday, advance waiting and a studio overrun. Both parties can explain the dates.
- [ ] From a WhatsApp link, authenticate by email if needed, return to the correct version, pin feedback and submit once. Prove free reopens and billed additions at exhausted allowance.
- [ ] Reconcile two currencies, cash and TDS, adjustments and balances. Creative approval triggers the invoice workflow. Unbilled obligations keep masters locked unless explicitly overridden.
- [ ] Verify isolation and positive permissions from §10, including allowed artist production access, the Owner’s project billing, side channels and deactivation.
- [ ] Execute the named cases in [ACCEPTANCE.md](ACCEPTANCE.md). Restore project data and files, replay one failed job and reconcile after a retry before the first client invitation.

## 16. Edge cases and open questions

The edge cases below have a decided behaviour for v1. Implementation defaults and validation decisions are recorded in DECISIONS.md.

### 16.1 Edge cases

| Scenario | Expected behaviour |
| --- | --- |
| Client confirms on a call, with nothing in writing | Sales can log the deal with a note. It is flagged "No written proof" until a PO or email is attached. The Brief lock card then becomes the written record of the terms |
| Advance not paid at kickoff (client rule on) | Brief lock waits; the ball is with the client; daily reminder. Sales or Admin can override with a reason |
| Client deducts TDS | Record the TDS with the payment. Settle invoice allocations under §8.4, showing cash and TDS separately |
| USD payment arrives short after bank charges | Admin records the shortfall as a write-off with a reason; the invoice closes |
| Client disputes a client-wait shift | The terms they accepted at brief lock and the audit log of when each version was shared and answered settle it |
| Change request declined | The out-of-scope comment is closed as "Not in scope". The round is unaffected |
| Deal lost after the quote | Marked Lost with a reason; it stays in the pipeline report for win-rate tracking |
| Client starts a 15 GB upload and closes the laptop | Upload resumes from the last finished part when they return, for up to 7 days |
| Two client reviewers contradict each other | Both stay drafts. A reviewer or Owner manually flags the conflict. The Client Owner submits one round |
| Client does not respond to a review | Reminders 4 working hours before the window ends, at expiry, then daily. Due date shifts. After 5 working days, sales is prompted to put the project on hold |
| Client sends feedback on WhatsApp instead of the app | Sales or the Design Head logs it "on behalf of" the client, with a screenshot. It still goes through a round |
| Render failure costs the studio a day | Due date does not move. Health turns At risk. The Design Head may raise a Timeline change request |
| Studio wants to delete a milestone that has versions | Not allowed. It can be archived, which hides it from the timeline but keeps its history |
| Wrong file shared with the client | The Design Head can unshare a version until the client has commented on it. The action is logged |
| Client Owner leaves the brand | Sales or Admin moves the owner role to another client user. Pending decision assignments transfer within the project. Invoices remain with the project |
| Project put on hold mid-milestone | Clock pauses. The timeline shows a grey "On hold" segment. Resuming shifts all remaining dates |
| One brief, three films | v1: one project per film, linked by a shared campaign tag. Record deliverables under §8.2 |

### 16.2 Implementation defaults

See [DECISIONS.md](../DECISIONS.md) for working hours, acceptance rules, roles, financial reporting, one-film projects, provider evaluation and what requires real studio confirmation. Use those defaults for local work. Use redacted or synthetic material until the studio approves real-client provider routing.

## 17. Implementation edition

The implementation edition incorporates the November product and technical review into the relevant sections. The decisive changes are project-scoped permissions, immutable review submissions, accepted deliverables, dependency-aware deadlines, separate cash and TDS, obligation-based master release and an evidence-based pilot. Section 15 and the delivery plan define the release boundary.
