/** Owner (master_admin) or admin may see profit-by-service and edit package items /
    service-category mappings. Mirrors SQL xos_can_edit_billing(). */

export function canViewEventProfit(me: { accountType: string; role: string } | null | undefined): boolean {
  return !!me && me.accountType === "staff" && (me.role === "master_admin" || me.role === "admin");
}

export function canEditServiceBoxes(me: { accountType: string; role: string } | null | undefined): boolean {
  return canViewEventProfit(me);
}
