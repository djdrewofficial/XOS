import { redirect } from "next/navigation";

/** Legacy URL — Staff Settings now lives under Staff / HR. */
export default function StaffSettingsRedirect() {
  redirect("/staff/settings");
}
