import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["xlsx", "postgres"],
  async redirects() {
    return [
      {
        source: "/registration",
        destination: "/register",
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
