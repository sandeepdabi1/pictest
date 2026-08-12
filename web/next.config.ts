import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // sharp is a native module — it ships a compiled libvips binary per platform.
  // Bundling it into the serverless function corrupts that, so the require
  // fails at runtime and every makeWebVersion() call throws. The catch in
  // lib/process.ts then swallows it, the photo is published unwatermarked, and
  // nothing ever surfaces as an error — which is exactly how 967 photos ended
  // up with no web copy while the code looked fine locally (macOS resolves the
  // binary from node_modules directly and never hits the bundling path).
  serverExternalPackages: ["sharp"],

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
