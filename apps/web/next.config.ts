import type { NextConfig } from "next";

// Read while building, so `next build` needs the same API_URL as the running dashboard.
const apiUrl = process.env["API_URL"] ?? "http://127.0.0.1:4200";

export default {
  // The browser only ever talks to the dashboard, so the login cookie needs no cross-site rules
  // and the API doesn't have to be public.
  rewrites: async () => [{ source: "/api/:path*", destination: `${apiUrl}/api/:path*` }],
  // Compression holds back small pieces of a response, which would delay the live logs.
  compress: false,
  poweredByHeader: false,
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        // No other site may show the dashboard in a frame and trick you into clicking it.
        { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
      ],
    },
  ],
} satisfies NextConfig;
