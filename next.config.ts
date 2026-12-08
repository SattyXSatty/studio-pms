import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["pg"],
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
