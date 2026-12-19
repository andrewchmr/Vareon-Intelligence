import type { NextConfig } from "next";

import pkg from "./package.json";

const nextConfig: NextConfig = {
  // Build "standalone": `.next/standalone/server.js` + cuma node_modules yang
  // beneran dipakai (file tracing) -- image `web` (docker/web.Dockerfile)
  // jalan tanpa `pnpm install` penuh, jauh lebih kecil.
  output: "standalone",
  poweredByHeader: false,
  // Versi build untuk UI (login/footer); di-inline saat build, bukan kunci env file.
  env: { NEXT_PUBLIC_APP_VERSION: pkg.version },
  // Halaman lama digantikan Entities (P7c); bookmark lama tetap sampai.
  async redirects() {
    return [
      {
        source: "/intelligence/threat-actor-room",
        destination: "/intelligence/entities?tab=actors",
        permanent: true,
      },
      {
        source: "/intelligence/attack-db",
        destination: "/intelligence/entities?tab=techniques",
        permanent: true,
      },
    ];
  },
  // Paritas dev dengan nginx prod: `/api/*` yang BUKAN route milik web (`/api/proxy`, `/api/auth/*`)
  // diteruskan ke cti-api, jadi personal access token + Swagger bisa dipakai di `pnpm dev`. `fallback`
  // jalan setelah route filesystem/dinamis, sehingga route app/api/ milik web selalu menang. Di prod
  // nginx menjawab lebih dulu, rewrite ini tidak pernah terkena. Tujuannya di-resolve saat `next build`
  // (output standalone), jadi di image prod ia praktis hanya berlaku di dev; prod bergantung pada nginx.
  async rewrites() {
    return {
      beforeFiles: [],
      afterFiles: [],
      fallback: [
        {
          source: "/api/:path*",
          destination: `${process.env.API_BASE_URL ?? "http://localhost:8000"}/api/:path*`,
        },
      ],
    };
  },
  async headers() {
    // CSP penuh (script-src) dan HSTS sengaja belum dipasang: CSP butuh nonce untuk script inline
    // Next.js dan HSTS di host dengan sertifikat self-signed bisa mengunci pengguna keluar.
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
};

export default nextConfig;
