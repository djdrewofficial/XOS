/**
 * Who can edit the v2 Planning tab vs view it read-only.
 * Field staff on an assigned event: view only (no app links / reset / demo).
 * Office with events=edit: full edit. Couples are unchanged (they use the app).
 */

export type PlanningViewer = {
  /** Me.fieldStaff — employee / marketing tier. */
  fieldStaff: boolean;
  /** moduleAccess("events") === "edit" */
  canEditEvents: boolean;
};

export type PlanningAccess = {
  /** See the Planning tab content (office always; field staff when assigned — page already gates). */
  canView: boolean;
  /** Edit planner notes, switch source, upload, run of show generate, etc. */
  canEdit: boolean;
  /** See Copy host/guest, reset links, demo mode overflow. */
  canManageAppAccess: boolean;
};

export function planningAccessFor(viewer: PlanningViewer): PlanningAccess {
  if (viewer.fieldStaff) {
    return { canView: true, canEdit: false, canManageAppAccess: false };
  }
  const canEdit = viewer.canEditEvents;
  return {
    canView: true,
    canEdit,
    canManageAppAccess: canEdit,
  };
}
