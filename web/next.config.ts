import type { NextConfig } from "next";

// FastAPI backend (../api). The browser only ever talks to this Next.js server;
// /api/* is proxied to FastAPI so both share one origin and the session cookie.
const API_URL = process.env.API_URL ?? "http://127.0.0.1:8100";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  experimental: {
    // Rewrites to an external server time out after 30s of silence by default;
    // RAG chat answers and the /api/rag/events stream can stay open longer.
    proxyTimeout: 10 * 60 * 1000,
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
