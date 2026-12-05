import { bcp47, type AppLocale } from "@/lib/locale";

export type EventStatus = {
  id: string;
  name: string;
  color: string;
  text_color: string;
  is_active: boolean;
  is_booked_group: boolean;
  is_pending_group: boolean;
  is_lost_sale_group: boolean;
  is_leads_group: boolean;
  sort_order: number;
  /** Venue-paid status (Booked EV). Part of event_financials_hidden. */
  hide_financials?: boolean | null;
};

export type Client = {
  id: string;
  first_name: string;
  last_name: string;
  organization: string | null;
  cell_phone: string | null;
  email: string | null;
  mailing_address: string | null;
  instagram: string | null;
  tiktok: string | null;
  notes: string | null;
  // corporate-agreement signer: the person who binds the company
  authorized_rep_name: string | null;
  authorized_rep_title: string | null;
  authorized_rep_email: string | null;
  authorized_rep_phone: string | null;
  sms_opt_in: boolean;
  created_at: string;
};

export type Venue = {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  travel_fee: number;
  setup_fee: number;
  load_in_details: string | null;
  notes: string | null;
  is_one_time: boolean;
};

export type Package = {
  id: string;
  category_id: string | null;
  name: string;
  default_price: number;
  included_hours: number;
  overtime_hourly: number;
  overtime_half_hourly: number;
  hourly_rate: number;
  is_hourly: boolean;
  deposit_value: number;
  is_active: boolean;
  display_order: number;
  /** Venue-paid package (Toscana). Part of event_financials_hidden. */
  hide_financials?: boolean | null;
};

export type Addon = {
  id: string;
  name: string;
  category: string | null;
  default_price: number;
  is_active: boolean;
};

export type Employee = {
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  permission_tier: "master_admin" | "admin" | "salesperson" | "employee";
  hourly_rate: number | null;
  is_active: boolean;
};

export type XEvent = {
  id: string;
  client_id: string | null;
  event_type_id: string | null;
  status_id: string | null;
  inquiry_source_id: string | null;
  salesperson_id: string | null;
  name: string;
  event_date: string | null;
  setup_time: string | null;
  start_time: string | null;
  end_time: string | null;
  guest_count: number | null;
  venue_id: string | null;
  package_id: string | null;
  package_price_override: number | null;
  package_price_locked?: number | null; // price pinned at assignment — catalog changes never reprice events
  package_version_no?: number | null;
  /** Per-event overtime $/hr override; null = pinned package version, then live package. */
  overtime_hourly?: number | null;
  overtime_fee: number;
  travel_fee: number;
  discount1_label: string | null;
  discount1_amount: number;
  discount2_label: string | null;
  discount2_amount: number;
  deposit_value: number;
  initial_contact_date: string | null;
  contract_sent_date: string | null;
  contract_due_date: string | null;
  contract_signed_date: string | null;
  // on-site approver for this event's changes / overtime (corporate agreement)
  decision_maker_name: string | null;
  decision_maker_phone: string | null;
  decision_maker_email: string | null;
  custom_fields: Record<string, string>;
  internal_notes: string | null;
  hide_financials?: boolean | null; // null = inherit event-type default
  pay_token?: string | null; // public /pay/<token> key (default gen_random_uuid)
  archived_at?: string | null; // non-null = archived: automations stopped, hidden from active lists
  created_at: string;
  // joined
  client?: Client | null;
  status?: EventStatus | null;
  venue?: Venue | null;
  package?: Package | null;
  event_type?: { id: string; name: string; hide_financials?: boolean | null } | null;
  salesperson?: Employee | null;
};

export type ScheduledPayment = {
  id: string;
  event_id: string;
  seq: number;
  due_date: string | null;
  amount: number;
  label: string | null;
};

export type Payment = {
  id: string;
  event_id: string | null;
  amount: number;
  method: string;
  paid_at: string;
  status: "approved" | "pending";
  notes: string | null;
  reason?: string | null;
  payer_name?: string | null;
  paypal_capture_id?: string | null;
  processing_fee?: number | null;
  bank_deposit_ref?: string | null;
};

export function money(
  n: number | null | undefined,
  locale: AppLocale | string = "en",
): string {
  return (n ?? 0).toLocaleString(bcp47(locale), { style: "currency", currency: "USD" });
}

export function eventTotal(e: XEvent): number {
  // override → price locked at assignment → live catalog price (pre-00030 fallback)
  const pkg = e.package_price_override ?? e.package_price_locked ?? e.package?.default_price ?? 0;
  // Cast every operand — if PostgREST ever returns these numeric columns as
  // strings, an un-cast operand would string-concatenate instead of add.
  return (
    Number(pkg) +
    Number(e.overtime_fee) +
    Number(e.travel_fee) -
    Number(e.discount1_amount) -
    Number(e.discount2_amount)
  );
}
