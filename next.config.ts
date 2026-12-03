import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // El PDF de cotizaciones lee public/logo-pdf.png (copia optimizada del logo) con fs; en Vercel serverless los archivos de
  // public/ no van dentro de la función a menos que se incluyan explícitamente.
  outputFileTracingIncludes: {
    "/api/quotes/[id]/pdf": ["./public/logo-pdf.png"],
    "/api/quotes/[id]/send": ["./public/logo-pdf.png"],
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  async headers() {
    return [
      {
        // Página pública de cotización: privada por diseño (sin caché, sin indexación, sin referrer, sin iframes).
        source: '/cotizacion/:path*',
        headers: [
          { key: 'Cache-Control', value: 'private, no-store, no-cache, must-revalidate, max-age=0' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive, nosnippet' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
        ],
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0' },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'Expires', value: '0' },
        ],
      },
      {
        source: '/manifest.json',
        headers: [
          { key: 'Cache-Control', value: 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0' },
          { key: 'Pragma', value: 'no-cache' },
          { key: 'Expires', value: '0' },
        ],
      },
    ]
  },
};

export default nextConfig;
