import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

const outfit = localFont({
  src: [
    { path: "../../public/fonts/outfit-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "../../public/fonts/outfit-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-outfit",
  display: "swap",
});

const poppins = localFont({
  src: [
    { path: "../../public/fonts/poppins-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "../../public/fonts/poppins-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-poppins",
  display: "swap",
});

const dmSans = localFont({
  src: [
    { path: "../../public/fonts/dm-sans-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "../../public/fonts/dm-sans-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "../../public/fonts/dm-sans-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-dm-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Pipeline by Xperienz — CGI Project Portal",
  description: "Enterprise CGI production portal for Xperienz and brand partners.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${outfit.variable} ${poppins.variable} ${dmSans.variable}`}>
      <body className="min-h-screen bg-bg text-text font-body antialiased">{children}</body>
    </html>
  );
}
