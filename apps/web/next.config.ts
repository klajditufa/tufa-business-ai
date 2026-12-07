import type { NextConfig } from "next";
import { resolve } from "node:path";

/** TUFA_DESKTOP=1: ndërtimi për programin desktop (apps/desktop), si server i pavarur pa Vercel. */
const desktop = process.env.TUFA_DESKTOP === "1";

const nextConfig: NextConfig = {
  ...(desktop ? { output: "standalone" as const, outputFileTracingRoot: resolve(__dirname, "../.."), images: { unoptimized: true } } : {}),
  // Faza 1: rendering dinamik klasik (cookies/sesion në çdo faqe të app-it).
  cacheComponents: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    },
  ],
};

export default nextConfig;
