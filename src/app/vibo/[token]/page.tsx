import { redirectViboTokenToStart } from "@/lib/viboRedirect";

/* Permanent redirect: old emailed /vibo/<token> links (and /welcome) keep working.
   Keep this file for at least 12 months after the Xpress DJs App cutover. */

export const dynamic = "force-dynamic";

export default async function ViboRedirectPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  redirectViboTokenToStart(token);
}
