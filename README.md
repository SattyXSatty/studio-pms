# Pipeline by Xperienz | Antigravity handoff v1.2

Unzip the package, open the **cgi-project-management** folder as the workspace, and paste the contents of [PROMPT_FOR_ANTIGRAVITY.md](PROMPT_FOR_ANTIGRAVITY.md) into Antigravity. Its first deliverable is the M0/M1 plan and validation checklist. The package contains the specification, references and test data for building the application.

Run `python3 tools/check_handoff.py` from this folder (Python 3.9+, standard library). The checker verifies the example ledger, booking totals, date examples, release expectations, links and coverage of the acceptance catalogue. Product tests, provider trials and pilot results are separate deliverables.

| File | Use |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Build rules, scope and order of authority |
| [docs/PRD.md](docs/PRD.md) / [PDF](docs/PRD.pdf) | Product and technical requirements, matching print copy |
| [DECISIONS.md](DECISIONS.md) | Chosen pilot defaults and decisions needing real evidence |
| [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) | M0–M10 with dependencies and exit criteria |
| [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md) | Product scenarios, actors and expected outcomes |
| [docs/seed-data.json](docs/seed-data.json) | Dated synthetic projects, people, scope, invoices, payments and review history |
| [docs/test-vectors.json](docs/test-vectors.json) | Machine-readable results to test the application against |
| [design/README.md](design/README.md) | Offline screens, including the 375 px mobile review journey |

The two-week validation phase can start with synthetic examples. The studio supplies real device results, confirms the commercial exceptions it actually permits and authorises providers before real client files enter the pilot.
