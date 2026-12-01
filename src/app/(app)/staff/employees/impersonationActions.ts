"use server";

import { revalidatePath } from "next/cache";
import { requireModule } from "@/lib/auth";
import { endImpersonation, startImpersonation, type ImpersonationResult } from "@/lib/impersonationServer";

/** Office staff with employees:edit — open XOS as this employee. */
export async function startStaffImpersonation(employeeId: string): Promise<ImpersonationResult> {
  await requireModule("employees", "edit", { mode: "throw" });
  const result = await startImpersonation(employeeId);
  if (result.ok) {
    revalidatePath("/", "layout");
  }
  return result;
}

/** Restore the admin session and clear the login-as cookie. */
export async function endStaffImpersonation(): Promise<ImpersonationResult> {
  const result = await endImpersonation({ reason: "returned" });
  if (result.ok) {
    revalidatePath("/", "layout");
  }
  return result;
}
