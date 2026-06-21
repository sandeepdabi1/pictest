import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow larger multipart bodies on Server Actions / route handlers for uploads.
  experimental: {
    serverActions: { bodySizeLimit: "25mb" },
  },
};

export default nextConfig;
