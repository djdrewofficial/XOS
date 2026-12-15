import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HelperAction } from "@/lib/helperSummary";
import {
  channelsHint,
  groupForHelperActions,
  groupHelpers,
  helperDisabledReason,
  helperRunsWithoutConfirm,
  helpersForActionsMenu,
  helperUndoable,
  isCrewSendHelper,
  isPureStatusChange,
  isStatusOnlyHelper,
  statusAutomationNames,
  statusGroupDotClass,
  statusGroupKind,
  targetStatusId,
} from "./helpers.ts";

const status = (type: string, extra: Partial<HelperAction> = {}) =>
  ({ type, ...extra }) as HelperAction;

describe("crew-send helpers stay off the header primary", () => {
  it("detects Employee Event Details style helpers as crew-send", () => {
    assert.equal(isCrewSendHelper({ actions: [status("send_email_staff")] }), true);
    assert.equal(isCrewSendHelper({ actions: [status("send_email")] }), false);
    assert.equal(
      isCrewSendHelper({ actions: [status("set_status"), status("send_email_staff")] }),
      false,
    );
  });
});

describe("event page v2 helper grouping (phase 3)", () => {
  it("classifies helpers by action mix into four menu groups", () => {
    assert.equal(groupForHelperActions([status("set_status")]), "change_status");
    assert.equal(groupForHelperActions([status("send_email")]), "send_to_client");
    assert.equal(groupForHelperActions([status("send_email_staff")]), "send_to_crew");
    assert.equal(groupForHelperActions([status("send_app_demo")]), "send_to_client");
    assert.equal(
      groupForHelperActions([status("set_status"), status("send_sms")]),
      "change_status_and_send",
    );
    // Status + note (no send) stays in change_status
    assert.equal(
      groupForHelperActions([status("set_status"), status("add_note")]),
      "change_status",
    );
    // Custom venue email with status → change_status_and_send
    assert.equal(
      groupForHelperActions([
        status("set_status"),
        status("send_email", { to: "custom" }),
      ]),
      "change_status_and_send",
    );
  });

  it("buckets helpers in menu order and drops empty groups", () => {
    const groups = groupHelpers([
      { id: "1", title: "Lead", button_text: "Active Lead", actions: [status("set_status")] },
      { id: "2", title: "Contract", button_text: "Send Contract", actions: [status("send_email")] },
      {
        id: "3",
        title: "Booked",
        button_text: "Mark Booked",
        actions: [status("set_status"), status("send_email")],
      },
      { id: "4", title: "Crew", button_text: "Employee Event Details", actions: [status("send_email_staff")] },
    ]);
    assert.deepEqual(
      groups.map((g) => g.group),
      ["change_status", "change_status_and_send", "send_to_client", "send_to_crew"],
    );
    assert.equal(groups[0].hint, "Nothing is sent");
    assert.equal(groups[1].hint, "Asks you to confirm");
    assert.equal(groups[2].helpers[0].id, "2");
    assert.equal(groups[3].helpers[0].id, "4");
  });

  it("detects status-only vs pure status vs sends", () => {
    assert.equal(isStatusOnlyHelper([status("set_status"), status("add_note")]), true);
    assert.equal(isStatusOnlyHelper([status("set_status"), status("send_email")]), false);
    assert.equal(isPureStatusChange([status("set_status")]), true);
    assert.equal(isPureStatusChange([status("set_status"), status("add_note")]), false);
    assert.equal(targetStatusId([status("set_status", { status_id: "s1" })]), "s1");
  });

  it("builds channel hints for menu rows", () => {
    assert.equal(channelsHint([status("send_email")]), "Email");
    assert.equal(channelsHint([status("send_sms")]), "Text");
    assert.equal(channelsHint([status("send_email"), status("send_sms")]), "Email + text");
    assert.equal(channelsHint([status("send_app_demo")]), "Email + text");
    assert.equal(channelsHint([status("set_status")]), null);
  });
});

describe("event page v2 helper greyed reasons", () => {
  const base = {
    statusId: "booked-ev",
    statusName: "Booked EV",
    ranHelperIds: [] as string[],
    hasPayments: false,
    statusNamesById: { booked: "Booked", "booked-ev": "Booked EV" },
  };

  it("greys helpers whose visible_status_ids do not match", () => {
    const reason = helperDisabledReason(
      {
        id: "h1",
        title: "Contact",
        button_text: "Booked Villa Contact Client",
        visible_status_ids: ["booked-ev"],
        actions: [status("send_email")],
      },
      { ...base, statusId: "lead", statusName: "Active Lead" },
    );
    assert.equal(reason, "Booked EV");
  });

  it("greys already-ran and payment-made helpers", () => {
    assert.equal(
      helperDisabledReason(
        {
          id: "h2",
          title: "After Sign",
          button_text: "Mark Booked",
          hide_if_already_ran: true,
          actions: [status("set_status"), status("send_email")],
        },
        { ...base, ranHelperIds: ["h2"] },
      ),
      "Already ran",
    );
    assert.equal(
      helperDisabledReason(
        {
          id: "h3",
          title: "Deposit",
          button_text: "Deposit",
          hide_if_payment_made: true,
          actions: [status("set_status")],
        },
        { ...base, hasPayments: true },
      ),
      "Payment already made",
    );
  });

  it("greys payment receipt on venue-paid events and current status", () => {
    assert.equal(
      helperDisabledReason(
        {
          id: "h4",
          title: "Send Payment Received Receipt",
          button_text: "Send Payment Receipt",
          actions: [status("send_email")],
        },
        { ...base, financialsHidden: true },
      ),
      "Off for venue-paid events",
    );
    assert.equal(
      helperDisabledReason(
        {
          id: "h5",
          title: "BOOKED EV",
          button_text: "BOOKED EV",
          actions: [status("set_status", { status_id: "booked-ev" })],
        },
        base,
      ),
      "Current status",
    );
  });

  it("keeps applicable helpers enabled and includes greyed rows in the menu list", () => {
    const rows = helpersForActionsMenu(
      [
        {
          id: "ok",
          title: "Send Contract",
          button_text: "Send Contract",
          actions: [status("send_email")],
        },
        {
          id: "hid",
          title: "Crew",
          button_text: "Employee Event Details",
          visible_status_ids: ["other"],
          actions: [status("send_email_staff")],
        },
      ],
      base,
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].disabledReason, null);
    assert.ok(rows[1].disabledReason);
  });
});

describe("which helpers skip the send dialog", () => {
  it("never treats a chained helper, journey, demo mode or unknown action as status-only", () => {
    assert.equal(isStatusOnlyHelper([status("set_status"), status("run_helper")]), false);
    assert.equal(isStatusOnlyHelper([status("set_status"), status("start_journey")]), false);
    assert.equal(isStatusOnlyHelper([status("set_status"), status("demo_mode_on")]), false);
    assert.equal(isStatusOnlyHelper([status("set_status"), status("something_new")]), false);
    assert.equal(
      isStatusOnlyHelper([status("set_status"), status("add_note"), status("set_date"), status("mark_notified")]),
      true,
    );
  });

  it("groups status + chained helper / journey under 'Change status and send'", () => {
    assert.equal(groupForHelperActions([status("set_status"), status("run_helper")]), "change_status_and_send");
    assert.equal(groupForHelperActions([status("set_status"), status("start_journey")]), "change_status_and_send");
    assert.equal(groupForHelperActions([status("run_helper")]), "send_to_client");
  });

  it("confirms helpers with a webhook and only offers Undo for a bare status change", () => {
    const bare = { actions: [status("set_status", { status_id: "s1" })] };
    assert.equal(helperRunsWithoutConfirm(bare), true);
    assert.equal(helperUndoable(bare), true);
    assert.equal(helperRunsWithoutConfirm({ ...bare, webhook_url: "https://hooks.example/x" }), false);
    assert.equal(helperUndoable({ ...bare, webhook_url: "https://hooks.example/x" }), false);
    const withNote = { actions: [status("set_status"), status("add_note")] };
    assert.equal(helperRunsWithoutConfirm(withNote), true);
    assert.equal(helperUndoable(withNote), false);
    assert.equal(helperRunsWithoutConfirm({ actions: [status("set_status"), status("send_sms")] }), false);
  });
});

describe("direct status automations", () => {
  it("lists auto-run helpers for this event type and app status notifications", () => {
    const map = statusAutomationNames(
      "wedding",
      [
        { title: "Booked email", auto_status_ids: ["booked"], event_type_ids: [] },
        { title: "Corporate only", auto_status_ids: ["booked"], event_type_ids: ["corporate"] },
        { title: "Wedding lost", auto_status_ids: ["lost"], event_type_ids: ["wedding"] },
        { title: "Manual", auto_status_ids: [] },
      ],
      [{ name: "You're booked!", status_ids: ["booked"] }],
    );
    assert.deepEqual(map.booked, ["Booked email", "App: You're booked!"]);
    assert.deepEqual(map.lost, ["Wedding lost"]);
    assert.equal(map.lead, undefined);
  });
});

describe("status group dots", () => {
  it("maps status flags to kind and dot class", () => {
    assert.equal(statusGroupKind({ is_booked_group: true }), "booked");
    assert.equal(statusGroupKind({ is_leads_group: true }), "leads");
    assert.equal(statusGroupKind({ is_lost_sale_group: true }), "lost");
    assert.equal(statusGroupKind({}), "pending");
    assert.equal(statusGroupDotClass("booked"), "bg-emerald-500");
    assert.equal(statusGroupDotClass("lost"), "bg-red-500");
  });
});
