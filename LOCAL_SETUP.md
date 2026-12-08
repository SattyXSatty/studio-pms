# Local Setup & M0/M1 Demo Guide — Pipeline by Xperienz

## Prerequisites
- Node.js 22+
- PostgreSQL 14+ (or Docker with `docker-compose.yml`)
- `ffmpeg` (for local media proxy transcoding; production Mumbai worker requires `--enable-libfreetype` for `drawtext` viewer watermarks)

## Quick Start (Local Postgres on port 5433)

1. Copy environment defaults:
   ```bash
   cp .env.example .env.local
   ```
2. Start PostgreSQL (either via `docker compose up -d` or local `pg_ctl` on port `5433` with database `pipeline`).
3. Install dependencies, apply all 4 migrations (including forced Postgres RLS), and load the deterministic seed:
   ```bash
   npm install
   npm run db:migrate
   npm run db:seed
   ```
   > Note: Run `python3 tools/check_handoff.py` on a clean checkout before `npm install` (as configured in `.github/workflows/ci.yml`), because the handoff checker recursively inspects all `*.md` files under the workspace root.
4. Run the automated verification suite (Auth matrix `AUTH-01`–`AUTH-05`, direct Postgres RLS on `pipeline_app`, and M0 multipart resume / 20 GiB boundary / ffmpeg proxy):
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```
5. Start the local dev server:
   ```bash
   npm run dev
   ```
   Open `http://127.0.0.1:3000/login` to exercise all six roles plus project backup (`anika@example.test`), freelancer (`aman@example.test`), and cross-project same-brand isolation (`lakshmi@example.test` on Veda Cookware).

## Role Demo Checklist (M1)
- **Siddharth (`admin + sales`)**: Full projects, prospects, deal notes, billing, Revenue API, user management, and audited read-only `preview-as`.
- **Meera (`sales`)**: Full projects, prospects, billing, Revenue API; denied team load and admin settings.
- **Arjun (`design_head`)**: All projects and Won handoffs with payment status chip (`Advance received`) and `proofOnFile`, zero amounts or PO files; prospects controlled by Admin capability toggle.
- **Kavya (`artist`)**: Exactly 3 assigned projects (`XP-2611-011`, `XP-2611-012`, `XP-2611-013`), internal threads & internal versions; `404` on unassigned projects, prospects, billing, and Revenue.
- **Aman (`freelance artist`, `access_ends_on = 2026-12-15`)**: Accesses `XP-2611-012` before cutoff; immediate `401` on API and master byte-range requests after cutoff.
- **Riya (`client_owner`, Kestrel Audio)**: Sees `XP-2611-009`, issued invoice `INV-2611-044`, priced change requests, and 375 px mobile review with private drafts.
- **Anika (`client_reviewer` + named backup, Kestrel Audio)**: Can submit rounds and approve creative versions; denied brief confirmation, priced change approvals, and invoices.
- **Dev (`client_reviewer`, Kestrel Audio)**: Can draft feedback; denied invoices, CR prices, and round submission.
- **Lakshmi (`client_owner`, Veda Cookware)**: Sees `XP-2611-013` only; `404` on Leela's `XP-2610-004` despite sharing the same client company.
