import { redirect } from "next/navigation";

/** Legacy URL — bookmarks and in-app links keep working. */
export default function EmployeesRedirect() {
  redirect("/staff/employees");
}
