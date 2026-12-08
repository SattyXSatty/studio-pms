import Link from "next/link";

export default function NotFound() {
  return (
    <div className="min-h-screen bg-[#0a0a0b] text-[#f5f5f5] flex flex-col">
      <header className="border-b border-white/[0.08] bg-[#121214]">
        <div className="mx-auto flex h-14 max-w-[1280px] items-center justify-between px-4 md:px-6">
          <Link href="/projects" className="flex items-center gap-2.5">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M5 5L19 19M19 5L5 19" stroke="#E26F26" strokeWidth="3.2" strokeLinecap="round" />
            </svg>
            <span className="font-display text-[16px] font-semibold tracking-[-0.02em] text-[#ffffff]">
              XPERIENZ
            </span>
            <span className="text-white/25">/</span>
            <span className="font-display text-[15px] text-[#a1a1a8]">Pipeline</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-16 hero-glow">
        <div className="w-full max-w-md rounded-2xl border border-white/[0.08] bg-[#121214] p-8 text-center space-y-4">
          <div className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#E26F26]">
            404 · Not Found
          </div>
          <h1 className="font-heading text-[26px] font-semibold tracking-[-0.02em] text-[#ffffff]">
            Page not found
          </h1>
          <p className="text-[14px] leading-[22px] text-[#a1a1a8]">
            This project, version, or page does not exist or is outside your access scope.
          </p>
          <div className="pt-2">
            <Link
              href="/projects"
              className="inline-flex items-center justify-center h-11 px-6 rounded-full bg-[#E26F26] hover:bg-[#f08a4b] text-[#0e0e11] font-display font-semibold text-[14px] transition"
            >
              Back to projects
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
