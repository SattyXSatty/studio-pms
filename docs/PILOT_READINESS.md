# Pilot Candidate Readiness — Pipeline by Xperienz (M0–M9)

Date: 25 November 2026  
Target Audience: Enterprise CGI brand teams (Bosch, Bajaj, Havells, Audac, Singer, Eureka, and studio pilot clients)

## 1. Automated Verification Coverage (Verified Locally on PostgreSQL 14 + Forced RLS)

| Acceptance ID | Status | Verified Through Production Entry Points |
| --- | --- | --- |
| `AUTH-01` – `AUTH-05` | **PASS** | `tests/auth/auth-matrix.test.ts` + `tests/db/rls.test.ts` (non-superuser `pipeline_app`, forced RLS, zero draft leakage, same-brand cross-project isolation, freelancer expiry, audited read-only preview, last-Admin guard) |
| `SCOPE-01` | **PASS** | `tests/m2/deal-kickoff.test.ts` (call-only proof pending, replay dedup, out-of-scope CR boundary, kickoff concurrency, zero access before invite acceptance) |
| `CLOCK-01` – `CLOCK-03` | **PASS** | `tests/m4/timeline-clock.test.ts` (parallel groups `[[2,2],[1]]=3d`, overlapping wait/hold union `480m -> 2026-11-27`, holiday review window `2026-11-23T16:00`, forecast vs. contractual separation) |
| `REVIEW-01` – `REVIEW-03` | **PASS** | `tests/m6/review-loop.test.ts` + `tests/m7/approvals-and-changes.test.ts` (concurrent Owner/Backup race, stale draft check, free reopens at 3/3, out-of-scope refund keeping ordinal, double-approve extra round once, V2 anchor mapping, draft-safe supersession) |
| `MEDIA-01` & `MEDIA-03` | **PASS (local)** | `tests/media/multipart-resume.test.ts` + `tests/m5/asset-pipeline.test.ts` + `scripts/backup-restore-drill.sh` (20 GiB boundary, 20 GiB+1B reject, re-auth resume + SHA-256, 7-day cleanup, forced proxy failure + retry, Postgres backup/restore drill) |
| `FIN-01` – `FIN-04` | **PASS** | `tests/m3/brief-and-payments.test.ts` + `tests/m8/billing-and-release.test.ts` (exact INR/USD vector match, all 13 `release_cases`, USD write-off + reversal re-locking masters while keeping download audit, scoped release override) |
| `OPS-01` | **PASS** | `tests/m9/hardening-ops.test.ts` (deduplication, removed recipient skipped while queued, WA opt-out & failure → email fallback, replay idempotency, log redaction, `< 300 ms` timeline latency) |

## 2. External & Device Gates Required Before Inviting First Live Pilot Client (`M10` / `OPS-02`)

1. **Physical Device Run (`MEDIA-02`):** Execute the 375 px WhatsApp-link → email magic-link → frame-step → pin → submit/approve flow on a real iPhone (iOS Safari) and Android phone (Chrome), recording <2 s first-frame playback on a 20 Mbps profile.
2. **Cloud Infrastructure (India / Mumbai `ap-south-1`):** Provision AWS Mumbai S3 + RDS Postgres + `ffmpeg` worker compiled with `--enable-libfreetype` for dynamic `drawtext` viewer watermarks, and re-run the 10 GB WAN resume trial.
3. **Approved External Credentials:** Configure Google Workspace OAuth (`xperie.nz`), Resend/Postmark domain (`projects@xperie.nz`), and Meta WhatsApp Business API verified templates.
4. **Studio Owner Sign-Off:** Named Studio Admin, Design Head, Sales, and Accounts sign off on [DECISIONS.md](../DECISIONS.md) defaults, data residency/retention policy, and [docs/trials/media-comparison.md](trials/media-comparison.md).
