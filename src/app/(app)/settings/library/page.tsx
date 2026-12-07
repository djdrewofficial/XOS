import { redirect } from "next/navigation";

export default function LibrarySettingsRedirect() {
  redirect("/account/library");
}
