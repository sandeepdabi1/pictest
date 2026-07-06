import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Allow larger multipart bodies on Server Actions / route handlers for uploads.
  experimental: {
    serverActions: { bodySizeLimit: "25mb" },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          // Don't let browsers guess content types (blocks some XSS vectors).
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Other sites can't put PicTest in an <iframe> (clickjacking).
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          // Outbound links only learn our origin, not full gallery URLs.
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Camera stays allowed for our own selfie capture; mic never used.
          { key: "Permissions-Policy", value: "camera=(self), microphone=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
