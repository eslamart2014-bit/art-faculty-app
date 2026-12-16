import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Brotli/gzip compression for all responses – reduces ~70% size on slow mobile
  compress: true,

  async headers() {
    return [
      // Allow Telegram Mini Apps (Android/Huawei WebView, Telegram Desktop, Telegram Web) to frame /tg/* and /system
      {
        source: '/((?!tg/|tg$|system|system/).*)',
        headers: [
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        ],
      },
      {
        source: '/(tg|tg/.*|system|system/.*)',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'self' https://*.telegram.org https://web.telegram.org https://webk.telegram.org https://weba.telegram.org",
          },
        ],
      },
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-XSS-Protection', value: '1; mode=block' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
        ],
      },
      // Service worker must always revalidate
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' },
        ],
      },
      // Purge any stale cache on admin-preview
      {
        source: '/admin-preview',
        headers: [
          { key: 'Clear-Site-Data', value: '"cache"' },
          { key: 'Cache-Control', value: 'no-store, must-revalidate' },
        ],
      },
    ];
  },
};

export default nextConfig;
