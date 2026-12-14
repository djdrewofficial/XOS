/** Who pays Phase 5 — shared types. */

export type Payer = "client" | "venue";

export type PayerSource = "rule" | "override" | "backfill" | "auto";

export type LineKind = "package" | "addon" | "overtime" | "travel" | "setup_fee" | "fees" | "any";

export type PayerMode = "auto" | "client_all" | "venue_all";

export type BillingPartner = {
  id: string;
  kind: "venue" | "planner" | "company";
  name: string;
  venue_id: string | null;
  terms_days: number;
  due_basis: "after_event" | "on_invoice" | "net_from_event";
  is_active: boolean;
};

export type BillingPayerRule = {
  id: string;
  billing_partner_id: string;
  venue_id: string | null;
  inquiry_source_id: string | null;
  line_kind: LineKind;
  package_id: string | null;
  package_category_id: string | null;
  addon_id: string | null;
  addon_category_id: string | null;
  payer: Payer;
  priority: number;
  effective_from: string | null;
  effective_to: string | null;
  is_active: boolean;
  notes: string | null;
  created_at?: string | null;
};

export type ResolveContext = {
  eventId: string;
  venueId: string | null;
  inquirySourceId: string | null;
  eventDate: string | null;
  packageId: string | null;
  packageCategoryId: string | null;
  payerMode?: PayerMode | null;
  /** Add-on category when resolving a single add-on line. */
  addonCategoryId?: string | null;
  /** Add-on id → category, for resolving several add-on lines with one context. */
  addonCategories?: Record<string, string | null>;
  /** Package id → category, when resolving a package other than the event's current one. */
  packageCategories?: Record<string, string | null>;
  rules: BillingPayerRule[];
  partners: BillingPartner[];
};

export type ResolveResult = {
  payer: Payer;
  billingPartnerId: string | null;
  ruleId: string | null;
  ruleNotes: string | null;
  source: PayerSource;
};

export type BalanceByPayer = {
  payer: Payer;
  billingPartnerId: string | null;
  charges: number;
  paid: number;
  balance: number;
};

export type AgeBucket = "not_due" | "1_30" | "31_60" | "60_plus" | "paid";

export type ReceivableRow = {
  billingPartnerId: string;
  partnerName: string;
  eventId: string;
  eventName: string;
  eventDate: string | null;
  dueOn: string | null;
  poNumber: string | null;
  amount: number;
  paid: number;
  openBalance: number;
  ageBucket: AgeBucket;
  daysPastDue: number;
};

export type DryRunSection =
  | "venue_paid_package"
  | "venue_paid_addon_client"
  | "check_payment_venue"
  | "electronic_payment_client"
  | "cash_review"
  | "odd_venue_review"
  | "venue_paid_fees_client"
  | "check_review_no_partner"
  | "partner_venue_unflagged_review"
  | "venue_paid_schedule_review";

export type DryRunRow = {
  section: DryRunSection | string;
  eventId: string;
  eventName: string | null;
  detail: string;
  proposedPayer: Payer | null;
  amount: number | null;
};

export type DryRunSummary = {
  counts: Record<string, number>;
  rows: DryRunRow[];
};
