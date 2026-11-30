import { redirect } from "next/navigation";

/** Legacy URL — bookmarks and in-app links keep working. */
export default async function EmployeeRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/staff/employees/${id}`);
}
