# Offline screen references

Open the HTML locally with the bundled fonts. The first eight screens use illustrative navigation between different role perspectives. Production navigation must stay in the authenticated user’s role. In screen 09, the frame-stepping, draft, decision and return flows run locally with a synthetic numbered clip.

| Screen | User and design intent |
| --- | --- |
| [01 Projects](screens/01-projects-design-head.html) | Design Head queue, project health and dated capacity |
| [02 Revenue](screens/02-revenue-sales-accounts.html) | Sales period activity and cutoff balances by currency, with cash and TDS split |
| [03 Project workspace](screens/03-project-workspace.html) | Design Head sees deadlines, version activity and payment status |
| [04 Kickoff](screens/04-deal-confirmed-kickoff.html) | Design Head accepts a confirmed scope, assigns people and invites clients |
| [05 Desktop review](screens/05-review-client.html) | Owner consolidates client drafts on a shared version |
| [06 Client project](screens/06-client-mobile.html) | Responsive client overview, own invoice and signed-in review entry |
| [07 Administration](screens/07-team-permissions-admin.html) | Fixed access boundaries and optional master download permission in full v1 |
| [08 Artist work](screens/08-artist-my-work.html) | Assigned production work only. Admin preview is a full-v1 reference |
| [09 Mobile review journey](screens/09-mobile-review.html) | Start signed out, simulate an invited email, return to V2, step frames, add a draft, resolve the flag and submit or approve |

Current HTML is the visual reference for each screen. The screenshots folder contains unchanged reference exports for screens 01 and 08. Screens with updated copy or interactions are supplied as HTML. Use PRD §§10 and 15 for runtime permissions and pilot scope.

[Tokens](tokens.css) and the [Tailwind theme](tailwind.theme.ts) define brand styles. Rebuild the static mockups as accessible components. Measure real device behavior using MEDIA-02.
