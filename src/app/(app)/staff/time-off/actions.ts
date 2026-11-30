"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getMe, requireModule, moduleAccess } from "@/lib/auth";
import {
  adminSetTimeOffStatus,
  deleteTimeOffRow,
  requestOwnTimeOff,
} from "@/lib/timeOffService";

function clean(v: FormDataEntryValue | null): string | null {
  const s = (v ?? "").toString().trim();
  return s === "" ? null : s;
}

export async function requestMyTimeOff(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const me = await getMe(supabase);
  if (!me?.employeeId || me.accountType !== "staff") {
    throw new Error("Your login is not linked to a staff profile.");
  }
  const start = clean(formData.get("start_date"));
  if (!start) throw new Error("Pick a start date.");
  const res = await requestOwnTimeOff(supabase, {
    employeeId: me.employeeId,
    startDate: start,
    endDate: clean(formData.get("end_date")),
    notes: clean(formData.get("notes")),
  });
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/staff/time-off");
  revalidatePath("/account/time-off");
  revalidatePath(`/staff/employees/${me.employeeId}`);
  revalidatePath("/");
}

export async function approveTimeOff(employeeId: string, timeOffId: string) {
  await requireModule("employees", "edit", { mode: "throw" });
  const supabase = await createClient();
  const res = await adminSetTimeOffStatus(supabase, timeOffId, "approved");
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/staff/time-off");
  revalidatePath(`/staff/employees/${employeeId}`);
  revalidatePath("/");
}

export async function denyTimeOff(employeeId: string, timeOffId: string) {
  await requireModule("employees", "edit", { mode: "throw" });
  const supabase = await createClient();
  const res = await adminSetTimeOffStatus(supabase, timeOffId, "denied");
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/staff/time-off");
  revalidatePath(`/staff/employees/${employeeId}`);
  revalidatePath("/");
}

export async function removeTimeOff(employeeId: string, timeOffId: string) {
  const supabase = await createClient();
  const me = await getMe(supabase);
  const isAdmin = (await moduleAccess("employees", supabase)) === "edit";
  if (!isAdmin && me?.employeeId !== employeeId) {
    throw new Error("Not authorized.");
  }
  const res = await deleteTimeOffRow(supabase, {
    timeOffId,
    employeeId,
    isAdmin,
  });
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/staff/time-off");
  revalidatePath("/account/time-off");
  revalidatePath(`/staff/employees/${employeeId}`);
  revalidatePath("/");
}
