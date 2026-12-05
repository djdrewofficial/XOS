import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// Security response headers applied to every route. Kept to the high-value,
// app-safe set (no CSP yet — a strict CSP needs per-route testing against the
// Supabase/Mailgun/GHL/image origins the app talks to, tracked as a follow-up).
const securityHeaders = [
  // force HTTPS for 2 years; only affects *.xos.xpressdjs.com, not sibling domains
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // stop MIME-sniffing (defends against content-type confusion attacks)
  { key: "X-Content-Type-Options", value: "nosniff" },
  // disallow being framed by other sites (clickjacking)
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  // don't leak full URLs/paths to third parties in the Referer header
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // turn off powerful browser features the app doesn't use
  { key: "Permissions-Policy", value: "browsing-topics=(), interest-cohort=(), payment=()" },
  { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
];

const nextConfig: NextConfig = {
  // PDF engine: keep puppeteer/chromium out of the webpack bundle and force the
  // chromium binaries into the serverless function's traced files
  serverExternalPackages: ["puppeteer-core", "@sparticuz/chromium"],
  // Every route that renders a PDF (htmlToPdf) must carry the chromium binary in its
  // traced files, or it 500s in prod ("no Chromium executable"). Glob the PDF areas:
  // dev test, event run-of-show, reports, and the outbox (contract PDF attachments).
  outputFileTracingIncludes: {
    "/api/dev-pdf-test": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/events/**": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/reports/**": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/cron/**": ["./node_modules/@sparticuz/chromium/bin/**"],
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    // Staff / HR move — keep bookmarks and old in-app links working.
    return [
      { source: "/employees", destination: "/staff/employees", permanent: true },
      { source: "/employees/:id", destination: "/staff/employees/:id", permanent: true },
      { source: "/settings/staff", destination: "/staff/settings", permanent: true },
    ];
  },
};

export default withNextIntl(nextConfig);
