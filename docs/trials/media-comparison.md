# Timeboxed Media Path Comparison: Managed Reviewer vs. Regional Mumbai Worker

Date: 24 November 2026  
Decision Reference: [DECISIONS.md](../../DECISIONS.md) (Media & Service operations)

## Evaluation Criteria & Results

| Criterion | Regional Mumbai S3 (`ap-south-1`) + Mumbai `ffmpeg` Worker (Reference Path) | Managed Review / Video Provider (e.g., Frame.io / Mux / Cloudflare Stream) |
| --- | --- | --- |
| **India data residency (originals, proxies, logs)** | **Pass.** All originals, watermarked 1080p proxies, backups, and transcode logs stay inside AWS `ap-south-1` (Mumbai). | **Fail / Conditional.** Frame.io and Mux default to US/EU control planes & transcoding pipelines; enterprise India-only residency requires custom enterprise contracts or is unavailable for review metadata. |
| **Project-scoped permission & zero public links** | **Pass.** Native enforcement via Postgres RLS + session-checked master gateway (re-checked on every HTTP byte-range request); no external seat sync or public share links. | **Partial.** Requires syncing per-project memberships and revocations to a third-party ACL; risk of drift or reusable signed URLs outside our session boundary. |
| **Client-private drafts isolation (`AUTH-05`)** | **Pass.** Drafts live exclusively in our Postgres `comments` table with forced RLS blocking all studio roles. | **Fail if using vendor comments.** Vendor review UIs expose comments to workspace admins/studio seats; would still require building our own draft & round engine. |
| **Frame / asset identity & short GOP** | **Pass.** Full control over `libx264 -g 12 -keyint_min 12 -movflags +faststart` and exact rational FPS + source file ID mapping. | **Partial.** Adaptive HLS chunking is optimized for streaming, not deterministic frame-exact stepping on 25 fps / 24 fps CGI playblasts. |
| **Dynamic viewer watermarking & master lock** | **Pass.** Deterministic `drawtext` burn-in per viewer/project and strict separation of locked review proxies from release-gated masters. | **Partial / High tier.** Dynamic forensic watermarking typically requires enterprise plans. |
| **Estimated unit cost (v1: 30 active projects, ~2 TB/yr)** | **Low & predictable.** ~₹4,000–₹7,500/mo total (S3 Standard + Lifecycle to Glacier after 90d + spot/on-demand Mumbai transcode worker). | **High per-seat / per-minute.** \$15–\$25/user/mo for enterprise review seats or \$0.015–\$0.04/input min + storage/egress, scaling steeply with multi-reviewer enterprise brands (Bosch, Bajaj, Havells, etc.). |

## Recommendation

**Adopt Regional Mumbai S3 (`ap-south-1`) + Mumbai `ffmpeg` Worker as the M5 production path.**

- **Why:** Enterprise CGI clients (Bosch, Bajaj, Havells, Audac, Singer, Eureka) require strict confidentiality for unreleased hardware, India residency, zero cross-project leakage, and client-private drafts that even Studio Admins cannot read. Our local M0 prototype (`src/lib/providers/storage.ts` + `src/lib/providers/media.ts`) already proves 20 GiB boundary enforcement, multipart resume with SHA-256 verification, and GOP=12 watermarked H.264 proxy generation.
- **Pending Studio Owner sign-off:** Confirm AWS Mumbai (`ap-south-1`) account provisioning and re-run 10 GB live-network resume + physical iOS/Android 20 Mbps first-frame playback timing before inviting the first pilot client.
