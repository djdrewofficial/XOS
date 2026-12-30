import { notFound } from "next/navigation";
import DesignsLinkFormHarness from "./Harness";

export const dynamic = "force-dynamic";

/**
 * Local-only mocked harness for the photobooth designs-link form.
 * Validates URL/label with the real helpers but never writes to Supabase.
 * 404 in production; middleware also gates this path to development.
 */
export default function PhotoboothDesignsFormDevPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="page-title mb-2">Photobooth designs form (mock)</h1>
      <p className="mb-6 text-sm text-zinc-500">
        Local harness — saves are validated in-memory only (no shared DB writes).
      </p>
      <DesignsLinkFormHarness />
    </div>
  );
}
