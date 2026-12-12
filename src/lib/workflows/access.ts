/** Owner (master_admin) or admin staff may edit workflow configuration. The
    database enforces the same rule (xos_can_edit_workflows, migration 00257). */
export function canEditWorkflows(me: { accountType: string; role: string } | null | undefined): boolean {
  return !!me && me.accountType === "staff" && (me.role === "master_admin" || me.role === "admin");
}
