// Stripe billing: status, checkout session, customer portal, and signed webhooks.

export interface BillingSubscriptionSummary {
  id: string;
  stripe_subscription_id: string;
  plan_id: string;
  status: string;
  current_period_end: number | null;
  updated_at: number;
}

export interface BillingInvoiceSummary {
  id: string;
  stripe_invoice_id: string;
  amount_due_cents: number;
  currency: string;
  status: string;
  period_start: number | null;
  period_end: number | null;
  created_at: number;
}

export interface BillingStatusQuery {
  org_id?: string;
}

export interface BillingStatusResponse {
  org_id: string;
  plan: string;
  suspended: boolean;
  grant_epoch: number;
  max_egress_gb_per_month: number | null;
  stripe_customer_id: string | null;
  subscription: BillingSubscriptionSummary | null;
  recent_invoices: BillingInvoiceSummary[];
}

export interface BillingCheckoutRequest {
  org_id?: string;
  plan_id?: string;
  price_id?: string;
  success_url?: string;
  cancel_url?: string;
}

export interface BillingCheckoutResponse {
  session_id: string;
  url: string;
}

export interface BillingPortalRequest {
  org_id?: string;
  return_url?: string;
}

export interface BillingPortalResponse {
  url: string;
}

export interface BillingWebhookResponse {
  received: true;
  type: string;
  handled: boolean;
}
