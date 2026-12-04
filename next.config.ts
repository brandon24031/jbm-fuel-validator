import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["pdfjs-dist", "@node-rs/argon2", "exceljs", "pg"],
  // pdf.js loads its worker module dynamically, so file tracing misses it.
  outputFileTracingIncludes: {
    "/**/*": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
  },
  // Public host name(s) the app is reached on through the tunnel / proxy (comma separated).
  experimental: {
    serverActions: {
      allowedOrigins: (process.env.PUBLIC_HOST ?? "").split(",").map((h) => h.trim()).filter(Boolean),
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
    ];
  },
};

export default nextConfig;
