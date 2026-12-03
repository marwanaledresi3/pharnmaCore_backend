-- ============================================================================
-- Migration موحّد نهائي: CRM + Budgeting + POS + الربط المحاسبي والإصلاحات
-- مدمج من: 001 + 002 + 003 + databaseOnixEdresSchema (منظّف من كل التكرار)
-- Merge Date: 2026-12-04 | الأصل: 2026-12-03
-- يفترض وجود جداول الأساس (companies, users, customers, currencies, ...)
-- ودالة public.audit_trigger() من السكيمة الأصلية
-- ============================================================================
BEGIN;

-- ═══════════════════════════════════════════════════════════════
-- 0) دالة تحديث updated_at (مطلوبة قبل كل الـ Triggers)
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
NEW.updated_at = NOW();
RETURN NEW;
END;
$$;

-- ═══════════════════════════════════════════════════════════════
-- 1) CRM Tables
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.opportunity_stages (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
stage_name character varying(100) NOT NULL,
stage_order integer NOT NULL,
probability_percentage numeric(5,2) DEFAULT 50 NOT NULL,
is_won_stage boolean DEFAULT false NOT NULL,
is_lost_stage boolean DEFAULT false NOT NULL,
color character varying(20),
description text,
is_active boolean DEFAULT true NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT opportunity_stages_pkey PRIMARY KEY (id),
CONSTRAINT opportunity_stages_company_order_unique UNIQUE (company_id, stage_order),
CONSTRAINT opportunity_stages_probability_check CHECK (
probability_percentage >= 0 AND probability_percentage <= 100
),
CONSTRAINT opportunity_stages_not_both CHECK (NOT (is_won_stage AND is_lost_stage))
);
COMMENT ON TABLE public.opportunity_stages IS 'مراحل خط الأنابيب البيعي';

CREATE TABLE IF NOT EXISTS public.leads (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
lead_number character varying(50) NOT NULL,
lead_source character varying(50) NOT NULL,
lead_status character varying(30) DEFAULT 'new'::character varying NOT NULL,
priority character varying(20) DEFAULT 'medium'::character varying NOT NULL,
first_name character varying(100) NOT NULL,
last_name character varying(100),
full_name character varying(200) GENERATED ALWAYS AS (
TRIM(first_name || ' ' || COALESCE(last_name, ''))
) STORED,
company_name character varying(200),
job_title character varying(100),
email character varying(255),
phone character varying(50),
mobile character varying(50),
address text,
city character varying(100),
country character varying(100),
industry character varying(100),
company_size character varying(30),
annual_revenue numeric(18,2),
website character varying(255),
notes text,
converted_to_customer_id uuid,
converted_at timestamp with time zone,
converted_by uuid,
assigned_to uuid,
assigned_at timestamp with time zone,
created_by uuid,
lead_score integer DEFAULT 0 NOT NULL,
last_contact_date date,
next_follow_up_date date,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT leads_pkey PRIMARY KEY (id),
CONSTRAINT leads_company_number_unique UNIQUE (company_id, lead_number),
CONSTRAINT leads_source_check CHECK (
(lead_source)::text = ANY (ARRAY[
'website'::text, 'referral'::text, 'cold_call'::text, 'event'::text,
'social_media'::text, 'advertisement'::text, 'email_campaign'::text,
'partner'::text, 'other'::text
])
),
CONSTRAINT leads_status_check CHECK (
(lead_status)::text = ANY (ARRAY[
'new'::text, 'contacted'::text, 'qualified'::text, 'unqualified'::text,
'nurturing'::text, 'converted'::text, 'lost'::text
])
),
CONSTRAINT leads_priority_check CHECK (
(priority)::text = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text, 'urgent'::text])
),
CONSTRAINT leads_score_check CHECK (lead_score >= 0 AND lead_score <= 100)
);
COMMENT ON TABLE public.leads IS 'العملاء المحتملون (Leads)';

CREATE TABLE IF NOT EXISTS public.sales_opportunities (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
opportunity_number character varying(50) NOT NULL,
opportunity_name character varying(255) NOT NULL,
lead_id uuid,
customer_id uuid,
stage_id uuid NOT NULL,
expected_revenue numeric(18,2) DEFAULT 0 NOT NULL,
currency_id uuid NOT NULL,
exchange_rate numeric(18,6) DEFAULT 1 NOT NULL,
probability_percentage numeric(5,2) DEFAULT 50 NOT NULL,
weighted_revenue numeric(18,2) GENERATED ALWAYS AS (
expected_revenue * (probability_percentage / 100.0)
) STORED,
expected_close_date date,
actual_close_date date,
description text,
deal_type character varying(50),
competition text,
decision_makers text,
status character varying(30) DEFAULT 'open'::character varying NOT NULL,
loss_reason character varying(100),
win_reason character varying(100),
assigned_to uuid NOT NULL,
created_by uuid,
converted_to_sales_order_id uuid,
converted_at timestamp with time zone,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT sales_opportunities_pkey PRIMARY KEY (id),
CONSTRAINT sales_opportunities_company_number_unique UNIQUE (company_id, opportunity_number),
CONSTRAINT sales_opportunities_expected_revenue_check CHECK (expected_revenue >= 0),
CONSTRAINT sales_opportunities_probability_check CHECK (
probability_percentage >= 0 AND probability_percentage <= 100
),
CONSTRAINT sales_opportunities_status_check CHECK (
(status)::text = ANY (ARRAY[
'open'::text, 'won'::text, 'lost'::text, 'abandoned'::text
])
),
CONSTRAINT sales_opportunities_customer_or_lead CHECK (
(customer_id IS NOT NULL) OR (lead_id IS NOT NULL)
)
);
COMMENT ON TABLE public.sales_opportunities IS 'الفرص البيعية وخط الأنابيب';

CREATE TABLE IF NOT EXISTS public.crm_activities (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
activity_type character varying(30) NOT NULL,
activity_date timestamp with time zone NOT NULL,
duration_minutes integer,
lead_id uuid,
opportunity_id uuid,
customer_id uuid,
subject character varying(255) NOT NULL,
description text,
location character varying(255),
status character varying(30) DEFAULT 'scheduled'::character varying NOT NULL,
outcome character varying(100),
notes text,
assigned_to uuid,
created_by uuid,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT crm_activities_pkey PRIMARY KEY (id),
CONSTRAINT crm_activities_type_check CHECK (
(activity_type)::text = ANY (ARRAY[
'call'::text, 'meeting'::text, 'email'::text, 'task'::text,
'demo'::text, 'presentation'::text, 'follow_up'::text, 'other'::text
])
),
CONSTRAINT crm_activities_status_check CHECK (
(status)::text = ANY (ARRAY[
'scheduled'::text, 'completed'::text, 'cancelled'::text, 'no_show'::text
])
),
CONSTRAINT crm_activities_at_least_one_ref CHECK (
(lead_id IS NOT NULL) OR (opportunity_id IS NOT NULL) OR (customer_id IS NOT NULL)
)
);
COMMENT ON TABLE public.crm_activities IS 'أنشطة CRM (مكالمات، اجتماعات، مهام)';

CREATE TABLE IF NOT EXISTS public.customer_segments (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
segment_name character varying(100) NOT NULL,
segment_code character varying(30) NOT NULL,
description text,
criteria jsonb DEFAULT '{}'::jsonb NOT NULL,
is_active boolean DEFAULT true NOT NULL,
created_by uuid,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT customer_segments_pkey PRIMARY KEY (id),
CONSTRAINT customer_segments_company_code_unique UNIQUE (company_id, segment_code)
);
COMMENT ON TABLE public.customer_segments IS 'شرائح العملاء للتصنيف';

CREATE TABLE IF NOT EXISTS public.customer_segment_memberships (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
customer_id uuid NOT NULL,
segment_id uuid NOT NULL,
assigned_at timestamp with time zone DEFAULT now() NOT NULL,
assigned_by uuid,
CONSTRAINT customer_segment_memberships_pkey PRIMARY KEY (id),
CONSTRAINT customer_segment_memberships_unique UNIQUE (customer_id, segment_id)
);
COMMENT ON TABLE public.customer_segment_memberships IS 'ربط العملاء بالشرائح';

-- ═══════════════════════════════════════════════════════════════
-- 2) Budgeting Tables
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.budgets (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
budget_number character varying(50) NOT NULL,
fiscal_year_id uuid NOT NULL,
name character varying(200) NOT NULL,
budget_type character varying(30) DEFAULT 'operational'::character varying NOT NULL,
start_date date NOT NULL,
end_date date NOT NULL,
total_budget numeric(18,2) DEFAULT 0 NOT NULL,
currency_id uuid NOT NULL,
exchange_rate numeric(18,6) DEFAULT 1 NOT NULL,
status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
approved_by uuid,
approved_at timestamp with time zone,
created_by uuid,
notes text,
approval_request_id uuid,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT budgets_pkey PRIMARY KEY (id),
CONSTRAINT budgets_company_number_unique UNIQUE (company_id, budget_number),
CONSTRAINT budgets_dates_check CHECK (end_date >= start_date),
CONSTRAINT budgets_total_budget_check CHECK (total_budget >= 0),
CONSTRAINT budgets_exchange_rate_check CHECK (exchange_rate > 0),
CONSTRAINT budgets_budget_type_check CHECK (
(budget_type)::text = ANY (ARRAY[
'operational'::text, 'capital'::text, 'project'::text, 'department'::text
])
),
CONSTRAINT budgets_status_check CHECK (
(status)::text = ANY (ARRAY[
'draft'::text, 'pending_approval'::text, 'approved'::text,
'rejected'::text, 'active'::text, 'closed'::text
])
)
);
COMMENT ON TABLE public.budgets IS 'الميزانيات السنوية والرأسمالية للشركات';

CREATE TABLE IF NOT EXISTS public.budget_items (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
budget_id uuid NOT NULL,
account_id uuid,
cost_center_id uuid,
department_id uuid,
project_id uuid,
item_name character varying(200) NOT NULL,
item_type character varying(30) DEFAULT 'expense'::character varying NOT NULL,
period_type character varying(20) DEFAULT 'annual'::character varying NOT NULL,
budgeted_amount numeric(18,2) DEFAULT 0 NOT NULL,
actual_amount numeric(18,2) DEFAULT 0 NOT NULL,
variance_amount numeric(18,2) GENERATED ALWAYS AS (budgeted_amount - actual_amount) STORED,
variance_percentage numeric(8,2) GENERATED ALWAYS AS (
CASE
WHEN budgeted_amount > 0
THEN ROUND(((budgeted_amount - actual_amount) / budgeted_amount) * 100, 2)
ELSE 0
END
) STORED,
notes text,
sort_order integer DEFAULT 0 NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT budget_items_pkey PRIMARY KEY (id),
CONSTRAINT budget_items_amounts_check CHECK (budgeted_amount >= 0 AND actual_amount >= 0),
CONSTRAINT budget_items_type_check CHECK (
(item_type)::text = ANY (ARRAY[
'revenue'::text, 'expense'::text, 'capital'::text, 'transfer'::text
])
),
CONSTRAINT budget_items_period_type_check CHECK (
(period_type)::text = ANY (ARRAY[
'annual'::text, 'quarterly'::text, 'monthly'::text, 'one_time'::text
])
),
CONSTRAINT budget_items_at_least_one_ref CHECK (
(account_id IS NOT NULL) OR (cost_center_id IS NOT NULL) OR (project_id IS NOT NULL)
)
);
COMMENT ON TABLE public.budget_items IS 'بنود الميزانية حسب الحساب أو مركز التكلفة';

CREATE TABLE IF NOT EXISTS public.budget_period_allocations (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
budget_item_id uuid NOT NULL,
period_year integer NOT NULL,
period_month integer NOT NULL,
allocated_amount numeric(18,2) DEFAULT 0 NOT NULL,
actual_amount numeric(18,2) DEFAULT 0 NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT budget_period_allocations_pkey PRIMARY KEY (id),
CONSTRAINT budget_period_allocations_unique UNIQUE (budget_item_id, period_year, period_month),
CONSTRAINT budget_period_allocations_amounts_check CHECK (allocated_amount >= 0 AND actual_amount >= 0),
CONSTRAINT budget_period_allocations_period_check CHECK (
period_month >= 1 AND period_month <= 12 AND
period_year >= 2000 AND period_year <= 2100
)
);
COMMENT ON TABLE public.budget_period_allocations IS 'التوزيع الشهري لبنود الميزانية';

CREATE TABLE IF NOT EXISTS public.budget_scenarios (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
budget_id uuid NOT NULL,
scenario_name character varying(150) NOT NULL,
scenario_type character varying(30) DEFAULT 'optimistic'::character varying NOT NULL,
adjustment_percentage numeric(8,2) DEFAULT 0 NOT NULL,
description text,
is_active boolean DEFAULT false NOT NULL,
created_by uuid,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT budget_scenarios_pkey PRIMARY KEY (id),
CONSTRAINT budget_scenarios_scenario_type_check CHECK (
(scenario_type)::text = ANY (ARRAY[
'optimistic'::text, 'pessimistic'::text, 'realistic'::text, 'custom'::text
])
)
);
COMMENT ON TABLE public.budget_scenarios IS 'سيناريوهات الميزانية (What-if Analysis)';

-- ═══════════════════════════════════════════════════════════════
-- 3) POS Tables
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pos_sessions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
cash_register_id uuid NOT NULL,
cash_register_shift_id uuid,
session_number character varying(50) NOT NULL,
opened_by uuid NOT NULL,
opened_at timestamp with time zone DEFAULT now() NOT NULL,
opening_balance numeric(14,2) DEFAULT 0 NOT NULL,
closing_balance numeric(14,2),
closed_at timestamp with time zone,
closed_by uuid,
total_sales numeric(14,2) DEFAULT 0 NOT NULL,
total_returns numeric(14,2) DEFAULT 0 NOT NULL,
total_discounts numeric(14,2) DEFAULT 0 NOT NULL,
total_transactions integer DEFAULT 0 NOT NULL,
expected_balance numeric(14,2),
actual_balance numeric(14,2),
variance numeric(14,2) GENERATED ALWAYS AS (
COALESCE(actual_balance, 0) - COALESCE(expected_balance, 0)
) STORED,
status character varying(20) DEFAULT 'open'::character varying NOT NULL,
notes text,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT pos_sessions_pkey PRIMARY KEY (id),
CONSTRAINT pos_sessions_company_number_unique UNIQUE (company_id, session_number),
CONSTRAINT pos_sessions_opening_balance_check CHECK (opening_balance >= 0),
CONSTRAINT pos_sessions_status_check CHECK (
(status)::text = ANY (ARRAY[
'open'::text, 'closing'::text, 'closed'::text, 'cancelled'::text
])
)
);
COMMENT ON TABLE public.pos_sessions IS 'جلسات نقاط البيع والورديات';

CREATE TABLE IF NOT EXISTS public.pos_transactions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
pos_session_id uuid NOT NULL,
transaction_number character varying(50) NOT NULL,
transaction_type character varying(20) DEFAULT 'sale'::character varying NOT NULL,
customer_id uuid,
customer_name character varying(200),
customer_phone character varying(50),
subtotal numeric(14,2) DEFAULT 0 NOT NULL,
discount_rate numeric(5,2) DEFAULT 0 NOT NULL,
discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
tax_total numeric(14,2) DEFAULT 0 NOT NULL,
total numeric(14,2) DEFAULT 0 NOT NULL,
paid_amount numeric(14,2) DEFAULT 0 NOT NULL,
change_amount numeric(14,2) DEFAULT 0 NOT NULL,
payment_method character varying(30) NOT NULL,
payment_reference character varying(100),
invoice_id uuid,
sales_order_id uuid,
status character varying(20) DEFAULT 'completed'::character varying NOT NULL,
cashier_user_id uuid NOT NULL,
notes text,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT pos_transactions_pkey PRIMARY KEY (id),
CONSTRAINT pos_transactions_company_number_unique UNIQUE (company_id, transaction_number),
CONSTRAINT pos_transactions_totals_check CHECK (
subtotal >= 0 AND discount_amount >= 0 AND
tax_total >= 0 AND total >= 0 AND paid_amount >= 0
),
CONSTRAINT pos_transactions_payment_method_check CHECK (
(payment_method)::text = ANY (ARRAY[
'cash'::text, 'card'::text, 'wallet'::text, 'mixed'::text, 'credit'::text
])
),
CONSTRAINT pos_transactions_status_check CHECK (
(status)::text = ANY (ARRAY[
'pending'::text, 'completed'::text, 'voided'::text, 'refunded'::text
])
)
);
COMMENT ON TABLE public.pos_transactions IS 'معاملات نقاط البيع اللحظية';

CREATE TABLE IF NOT EXISTS public.pos_transaction_items (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
pos_transaction_id uuid NOT NULL,
product_id uuid NOT NULL,
product_name character varying(200) NOT NULL,
sku character varying(50),
barcode character varying(100),
unit_id uuid,
quantity numeric(14,3) NOT NULL,
unit_price numeric(14,2) NOT NULL,
discount_rate numeric(5,2) DEFAULT 0 NOT NULL,
discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
tax_rate numeric(5,2) DEFAULT 0 NOT NULL,
tax_amount numeric(14,2) DEFAULT 0 NOT NULL,
line_total numeric(14,2) NOT NULL,
batch_id uuid,
is_return boolean DEFAULT false NOT NULL,
original_item_id uuid,
sort_order integer DEFAULT 0 NOT NULL,
created_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT pos_transaction_items_pkey PRIMARY KEY (id),
CONSTRAINT pos_transaction_items_quantity_check CHECK (quantity > 0),
CONSTRAINT pos_transaction_items_unit_price_check CHECK (unit_price >= 0),
CONSTRAINT pos_transaction_items_line_total_check CHECK (line_total >= 0)
);
COMMENT ON TABLE public.pos_transaction_items IS 'بنود معاملات نقاط البيع';

CREATE TABLE IF NOT EXISTS public.pos_drawer_movements (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
pos_session_id uuid NOT NULL,
movement_type character varying(30) NOT NULL,
amount numeric(14,2) NOT NULL,
reason character varying(200),
reference_type character varying(50),
reference_id uuid,
performed_by uuid NOT NULL,
performed_at timestamp with time zone DEFAULT now() NOT NULL,
notes text,
created_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT pos_drawer_movements_pkey PRIMARY KEY (id),
CONSTRAINT pos_drawer_movements_amount_check CHECK (amount > 0),
CONSTRAINT pos_drawer_movements_type_check CHECK (
(movement_type)::text = ANY (ARRAY[
'opening'::text, 'closing'::text, 'cash_in'::text, 'cash_out'::text,
'sale'::text, 'return'::text, 'refund'::text, 'payout'::text
])
)
);
COMMENT ON TABLE public.pos_drawer_movements IS 'حركات الدرج النقدي (فتح/إغلاق/سحب)';

CREATE TABLE IF NOT EXISTS public.pos_promotions (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
promotion_code character varying(50) NOT NULL,
promotion_name character varying(200) NOT NULL,
promotion_type character varying(30) NOT NULL,
discount_value numeric(14,2) NOT NULL,
min_purchase_amount numeric(14,2) DEFAULT 0 NOT NULL,
max_discount_amount numeric(14,2),
applicable_products uuid[],
applicable_categories character varying[],
start_date date NOT NULL,
end_date date NOT NULL,
usage_limit integer,
usage_count integer DEFAULT 0 NOT NULL,
is_active boolean DEFAULT true NOT NULL,
priority integer DEFAULT 0 NOT NULL,
created_by uuid,
created_at timestamp with time zone DEFAULT now() NOT NULL,
updated_at timestamp with time zone DEFAULT now() NOT NULL,
CONSTRAINT pos_promotions_pkey PRIMARY KEY (id),
CONSTRAINT pos_promotions_company_code_unique UNIQUE (company_id, promotion_code),
CONSTRAINT pos_promotions_type_check CHECK (
(promotion_type)::text = ANY (ARRAY[
'percentage'::text, 'fixed_amount'::text, 'buy_x_get_y'::text, 'bundle'::text
])
),
CONSTRAINT pos_promotions_dates_check CHECK (end_date >= start_date)
);
COMMENT ON TABLE public.pos_promotions IS 'العروض والخصومات اللحظية لنقاط البيع';

-- ═══════════════════════════════════════════════════════════════
-- 4) Indexes
-- ═══════════════════════════════════════════════════════════════
CREATE INDEX IF NOT EXISTS idx_opportunity_stages_company ON public.opportunity_stages(company_id, stage_order);
CREATE INDEX IF NOT EXISTS idx_leads_company_status ON public.leads(company_id, lead_status);
CREATE INDEX IF NOT EXISTS idx_leads_assigned_to ON public.leads(assigned_to) WHERE assigned_to IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_follow_up ON public.leads(company_id, next_follow_up_date) WHERE next_follow_up_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_email ON public.leads(email) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_phone ON public.leads(phone) WHERE phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sales_opportunities_company_status ON public.sales_opportunities(company_id, status);
CREATE INDEX IF NOT EXISTS idx_sales_opportunities_stage ON public.sales_opportunities(stage_id);
CREATE INDEX IF NOT EXISTS idx_sales_opportunities_assigned ON public.sales_opportunities(assigned_to);
CREATE INDEX IF NOT EXISTS idx_sales_opportunities_close_date ON public.sales_opportunities(expected_close_date) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS idx_crm_activities_opportunity ON public.crm_activities(opportunity_id) WHERE opportunity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_activities_lead ON public.crm_activities(lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_activities_customer ON public.crm_activities(customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_activities_date ON public.crm_activities(activity_date DESC);
CREATE INDEX IF NOT EXISTS idx_customer_segments_company ON public.customer_segments(company_id, is_active);
CREATE INDEX IF NOT EXISTS idx_customer_segment_memberships_customer ON public.customer_segment_memberships(customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_segment_memberships_segment ON public.customer_segment_memberships(segment_id);
CREATE INDEX IF NOT EXISTS idx_budgets_company_status ON public.budgets(company_id, status);
CREATE INDEX IF NOT EXISTS idx_budgets_fiscal_year ON public.budgets(fiscal_year_id);
CREATE INDEX IF NOT EXISTS idx_budget_items_budget ON public.budget_items(budget_id);
CREATE INDEX IF NOT EXISTS idx_budget_items_account ON public.budget_items(account_id) WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_budget_items_cost_center ON public.budget_items(cost_center_id) WHERE cost_center_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_budget_period_allocations_item ON public.budget_period_allocations(budget_item_id, period_year, period_month);
CREATE INDEX IF NOT EXISTS idx_pos_sessions_company_status ON public.pos_sessions(company_id, status);
CREATE INDEX IF NOT EXISTS idx_pos_sessions_cash_register ON public.pos_sessions(cash_register_id);
CREATE INDEX IF NOT EXISTS idx_pos_transactions_session ON public.pos_transactions(pos_session_id);
CREATE INDEX IF NOT EXISTS idx_pos_transactions_customer ON public.pos_transactions(customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pos_transactions_date ON public.pos_transactions(company_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_transaction_items_transaction ON public.pos_transaction_items(pos_transaction_id);
CREATE INDEX IF NOT EXISTS idx_pos_transaction_items_product ON public.pos_transaction_items(product_id);
CREATE INDEX IF NOT EXISTS idx_pos_drawer_movements_session ON public.pos_drawer_movements(pos_session_id, performed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_promotions_company_active ON public.pos_promotions(company_id, is_active, start_date, end_date);

-- ═══════════════════════════════════════════════════════════════
-- 5) Foreign Keys
-- ═══════════════════════════════════════════════════════════════
-- CRM
ALTER TABLE ONLY public.opportunity_stages
ADD CONSTRAINT opportunity_stages_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.leads
ADD CONSTRAINT leads_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.leads
ADD CONSTRAINT leads_converted_to_customer_id_fkey FOREIGN KEY (converted_to_customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.leads
ADD CONSTRAINT leads_converted_by_fkey FOREIGN KEY (converted_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.leads
ADD CONSTRAINT leads_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.leads
ADD CONSTRAINT leads_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES public.opportunity_stages(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_currency_id_fkey FOREIGN KEY (currency_id) REFERENCES public.currencies(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.sales_opportunities
ADD CONSTRAINT sales_opportunities_converted_to_so_id_fkey FOREIGN KEY (converted_to_sales_order_id) REFERENCES public.sales_orders(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.crm_activities
ADD CONSTRAINT crm_activities_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.crm_activities
ADD CONSTRAINT crm_activities_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES public.leads(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.crm_activities
ADD CONSTRAINT crm_activities_opportunity_id_fkey FOREIGN KEY (opportunity_id) REFERENCES public.sales_opportunities(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.crm_activities
ADD CONSTRAINT crm_activities_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.crm_activities
ADD CONSTRAINT crm_activities_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.crm_activities
ADD CONSTRAINT crm_activities_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.customer_segments
ADD CONSTRAINT customer_segments_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.customer_segments
ADD CONSTRAINT customer_segments_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.customer_segment_memberships
ADD CONSTRAINT customer_segment_memberships_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.customer_segment_memberships
ADD CONSTRAINT customer_segment_memberships_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.customer_segment_memberships
ADD CONSTRAINT customer_segment_memberships_segment_id_fkey FOREIGN KEY (segment_id) REFERENCES public.customer_segments(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.customer_segment_memberships
ADD CONSTRAINT customer_segment_memberships_assigned_by_fkey FOREIGN KEY (assigned_by) REFERENCES public.users(id) ON DELETE SET NULL;
-- Budgeting
ALTER TABLE ONLY public.budgets
ADD CONSTRAINT budgets_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budgets
ADD CONSTRAINT budgets_fiscal_year_id_fkey FOREIGN KEY (fiscal_year_id) REFERENCES public.fiscal_years(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.budgets
ADD CONSTRAINT budgets_currency_id_fkey FOREIGN KEY (currency_id) REFERENCES public.currencies(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.budgets
ADD CONSTRAINT budgets_approved_by_fkey FOREIGN KEY (approved_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budgets
ADD CONSTRAINT budgets_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budgets
ADD CONSTRAINT budgets_approval_request_id_fkey FOREIGN KEY (approval_request_id) REFERENCES public.approval_requests(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budget_items
ADD CONSTRAINT budget_items_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budget_items
ADD CONSTRAINT budget_items_budget_id_fkey FOREIGN KEY (budget_id) REFERENCES public.budgets(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budget_items
ADD CONSTRAINT budget_items_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.chart_of_accounts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budget_items
ADD CONSTRAINT budget_items_cost_center_id_fkey FOREIGN KEY (cost_center_id) REFERENCES public.cost_centers(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budget_items
ADD CONSTRAINT budget_items_department_id_fkey FOREIGN KEY (department_id) REFERENCES public.departments(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budget_items
ADD CONSTRAINT budget_items_project_id_fkey FOREIGN KEY (project_id) REFERENCES public.projects(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.budget_period_allocations
ADD CONSTRAINT budget_period_allocations_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budget_period_allocations
ADD CONSTRAINT budget_period_allocations_budget_item_id_fkey FOREIGN KEY (budget_item_id) REFERENCES public.budget_items(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budget_scenarios
ADD CONSTRAINT budget_scenarios_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budget_scenarios
ADD CONSTRAINT budget_scenarios_budget_id_fkey FOREIGN KEY (budget_id) REFERENCES public.budgets(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.budget_scenarios
ADD CONSTRAINT budget_scenarios_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;
-- POS
ALTER TABLE ONLY public.pos_sessions
ADD CONSTRAINT pos_sessions_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_sessions
ADD CONSTRAINT pos_sessions_cash_register_id_fkey FOREIGN KEY (cash_register_id) REFERENCES public.cash_registers(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.pos_sessions
ADD CONSTRAINT pos_sessions_cash_register_shift_id_fkey FOREIGN KEY (cash_register_shift_id) REFERENCES public.cash_register_shifts(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_sessions
ADD CONSTRAINT pos_sessions_opened_by_fkey FOREIGN KEY (opened_by) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.pos_sessions
ADD CONSTRAINT pos_sessions_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES public.users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_transactions
ADD CONSTRAINT pos_transactions_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_transactions
ADD CONSTRAINT pos_transactions_pos_session_id_fkey FOREIGN KEY (pos_session_id) REFERENCES public.pos_sessions(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.pos_transactions
ADD CONSTRAINT pos_transactions_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_transactions
ADD CONSTRAINT pos_transactions_invoice_id_fkey FOREIGN KEY (invoice_id) REFERENCES public.invoices(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_transactions
ADD CONSTRAINT pos_transactions_sales_order_id_fkey FOREIGN KEY (sales_order_id) REFERENCES public.sales_orders(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_transactions
ADD CONSTRAINT pos_transactions_cashier_user_id_fkey FOREIGN KEY (cashier_user_id) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.pos_transaction_items
ADD CONSTRAINT pos_transaction_items_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_transaction_items
ADD CONSTRAINT pos_transaction_items_pos_transaction_id_fkey FOREIGN KEY (pos_transaction_id) REFERENCES public.pos_transactions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_transaction_items
ADD CONSTRAINT pos_transaction_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.pos_transaction_items
ADD CONSTRAINT pos_transaction_items_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.units(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_transaction_items
ADD CONSTRAINT pos_transaction_items_batch_id_fkey FOREIGN KEY (batch_id) REFERENCES public.product_batches(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pos_drawer_movements
ADD CONSTRAINT pos_drawer_movements_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_drawer_movements
ADD CONSTRAINT pos_drawer_movements_pos_session_id_fkey FOREIGN KEY (pos_session_id) REFERENCES public.pos_sessions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_drawer_movements
ADD CONSTRAINT pos_drawer_movements_performed_by_fkey FOREIGN KEY (performed_by) REFERENCES public.users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.pos_promotions
ADD CONSTRAINT pos_promotions_company_id_fkey FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pos_promotions
ADD CONSTRAINT pos_promotions_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(id) ON DELETE SET NULL;

-- ═══════════════════════════════════════════════════════════════
-- 6) Triggers: updated_at + audit
-- ═══════════════════════════════════════════════════════════════
CREATE TRIGGER trg_opportunity_stages_updated_at BEFORE UPDATE ON public.opportunity_stages
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_leads_updated_at BEFORE UPDATE ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_sales_opportunities_updated_at BEFORE UPDATE ON public.sales_opportunities
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_crm_activities_updated_at BEFORE UPDATE ON public.crm_activities
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_customer_segments_updated_at BEFORE UPDATE ON public.customer_segments
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_budgets_updated_at BEFORE UPDATE ON public.budgets
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_budget_items_updated_at BEFORE UPDATE ON public.budget_items
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_budget_period_allocations_updated_at BEFORE UPDATE ON public.budget_period_allocations
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_budget_scenarios_updated_at BEFORE UPDATE ON public.budget_scenarios
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_pos_sessions_updated_at BEFORE UPDATE ON public.pos_sessions
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_pos_transactions_updated_at BEFORE UPDATE ON public.pos_transactions
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_pos_promotions_updated_at BEFORE UPDATE ON public.pos_promotions
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_opportunity_stages_audit AFTER INSERT OR UPDATE OR DELETE ON public.opportunity_stages
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_leads_audit AFTER INSERT OR UPDATE OR DELETE ON public.leads
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_sales_opportunities_audit AFTER INSERT OR UPDATE OR DELETE ON public.sales_opportunities
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_crm_activities_audit AFTER INSERT OR UPDATE OR DELETE ON public.crm_activities
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_budgets_audit AFTER INSERT OR UPDATE OR DELETE ON public.budgets
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_budget_items_audit AFTER INSERT OR UPDATE OR DELETE ON public.budget_items
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_pos_sessions_audit AFTER INSERT OR UPDATE OR DELETE ON public.pos_sessions
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_pos_transactions_audit AFTER INSERT OR UPDATE OR DELETE ON public.pos_transactions
FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

-- ═══════════════════════════════════════════════════════════════
-- 7) Seed Functions + Triggers على companies
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_seed_crm_opportunity_stages(p_company_id uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
v_count integer := 0;
BEGIN
INSERT INTO public.opportunity_stages (
company_id, stage_name, stage_order, probability_percentage,
is_won_stage, is_lost_stage, color, is_active
) VALUES
(p_company_id, 'تأهيل أولي',   1, 10,  false, false, '#94a3b8', true),
(p_company_id, 'احتياج مؤكد',  2, 25,  false, false, '#3b82f6', true),
(p_company_id, 'عرض سعر مرسل', 3, 50,  false, false, '#f59e0b', true),
(p_company_id, 'تفاوض',        4, 70,  false, false, '#8b5cf6', true),
(p_company_id, 'قرار نهائي',   5, 90,  false, false, '#10b981', true),
(p_company_id, 'تم الفوز',     6, 100, true,  false, '#22c55e', true),
(p_company_id, 'تم الخسارة',   7, 0,   false, true,  '#ef4444', true)
ON CONFLICT (company_id, stage_order) DO NOTHING;
GET DIAGNOSTICS v_count = ROW_COUNT;
RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_seed_company_crm_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
INSERT INTO public.settings (company_id, key, value) VALUES
(NEW.id, 'crm_enabled',                              to_jsonb(false)),
(NEW.id, 'crm_default_lead_source',                  to_jsonb('website'::text)),
(NEW.id, 'crm_lead_auto_assignment',                 to_jsonb(true)),
(NEW.id, 'crm_lead_score_enabled',                   to_jsonb(true)),
(NEW.id, 'crm_lead_score_hot_threshold',             to_jsonb(80)),
(NEW.id, 'crm_lead_score_warm_threshold',            to_jsonb(50)),
(NEW.id, 'crm_lead_score_cold_threshold',            to_jsonb(20)),
(NEW.id, 'crm_opportunity_auto_close_days',          to_jsonb(90)),
(NEW.id, 'crm_activity_reminder_enabled',            to_jsonb(true)),
(NEW.id, 'crm_activity_reminder_minutes_before',     to_jsonb(30)),
(NEW.id, 'crm_follow_up_default_days',               to_jsonb(7)),
(NEW.id, 'crm_convert_lead_auto_create_customer',    to_jsonb(true)),
(NEW.id, 'crm_duplicate_detection_enabled',          to_jsonb(true)),
(NEW.id, 'crm_numbering_lead_prefix',                to_jsonb('LD-'::text)),
(NEW.id, 'crm_numbering_opportunity_prefix',         to_jsonb('OPP-'::text)),
(NEW.id, 'crm_lost_reason_required',                 to_jsonb(true))
ON CONFLICT (company_id, key) DO NOTHING;
PERFORM public.fn_seed_crm_opportunity_stages(NEW.id);
RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_seed_company_budget_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
INSERT INTO public.settings (company_id, key, value) VALUES
(NEW.id, 'budgeting_enabled',                    to_jsonb(false)),
(NEW.id, 'budgeting_fiscal_year_required',       to_jsonb(true)),
(NEW.id, 'budgeting_default_period_type',        to_jsonb('annual'::text)),
(NEW.id, 'budgeting_distribution_method',        to_jsonb('equal'::text)),
(NEW.id, 'budgeting_allow_negative_variance',    to_jsonb(false)),
(NEW.id, 'budgeting_variance_alert_threshold',   to_jsonb(90)),
(NEW.id, 'budgeting_variance_block_threshold',   to_jsonb(100)),
(NEW.id, 'budgeting_require_approval',           to_jsonb(true)),
(NEW.id, 'budgeting_copy_from_previous',         to_jsonb(true)),
(NEW.id, 'budgeting_numbering_prefix',           to_jsonb('BDG-'::text))
ON CONFLICT (company_id, key) DO NOTHING;
RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_seed_company_pos_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
INSERT INTO public.settings (company_id, key, value) VALUES
(NEW.id, 'pos_enabled',                          to_jsonb(false)),
(NEW.id, 'pos_require_shift',                    to_jsonb(true)),
(NEW.id, 'pos_allowed_payment_methods',          to_jsonb(ARRAY['cash','card','wallet'])),
(NEW.id, 'pos_default_payment_method',           to_jsonb('cash'::text)),
(NEW.id, 'pos_allow_mixed_payment',              to_jsonb(true)),
(NEW.id, 'pos_print_receipt_auto',               to_jsonb(true)),
(NEW.id, 'pos_allow_returns',                    to_jsonb(true)),
(NEW.id, 'pos_return_within_days',               to_jsonb(14)),
(NEW.id, 'pos_max_discount_rate',                to_jsonb(20)),
(NEW.id, 'pos_discount_require_approval_above',  to_jsonb(10)),
(NEW.id, 'pos_numbering_prefix',                 to_jsonb('POS-'::text)),
(NEW.id, 'pos_session_numbering_prefix',         to_jsonb('SES-'::text)),
(NEW.id, 'pos_barcode_search_enabled',           to_jsonb(true)),
(NEW.id, 'pos_promotions_enabled',               to_jsonb(true)),
(NEW.id, 'pos_drawer_variance_tolerance',        to_jsonb(5))
ON CONFLICT (company_id, key) DO NOTHING;
RETURN NEW;
END;
$$;

CREATE TRIGGER trg_company_seed_crm_settings
AFTER INSERT ON public.companies
FOR EACH ROW EXECUTE FUNCTION public.fn_seed_company_crm_settings();
CREATE TRIGGER trg_company_seed_budget_settings
AFTER INSERT ON public.companies
FOR EACH ROW EXECUTE FUNCTION public.fn_seed_company_budget_settings();
CREATE TRIGGER trg_company_seed_pos_settings
AFTER INSERT ON public.companies
FOR EACH ROW EXECUTE FUNCTION public.fn_seed_company_pos_settings();

-- ═══════════════════════════════════════════════════════════════
-- 8) تهيئة الشركات الموجودة (تفعّل company_modules)
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_initialize_module_settings_and_seeds(p_company_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
INSERT INTO public.settings (company_id, key, value) VALUES
(p_company_id, 'budgeting_enabled', to_jsonb(false)),
(p_company_id, 'budgeting_default_period_type', to_jsonb('annual'::text)),
(p_company_id, 'budgeting_distribution_method', to_jsonb('equal'::text)),
(p_company_id, 'budgeting_variance_alert_threshold', to_jsonb(90)),
(p_company_id, 'budgeting_variance_block_threshold', to_jsonb(100)),
(p_company_id, 'budgeting_require_approval', to_jsonb(true)),
(p_company_id, 'budgeting_numbering_prefix', to_jsonb('BDG-'::text))
ON CONFLICT (company_id, key) DO NOTHING;
INSERT INTO public.settings (company_id, key, value) VALUES
(p_company_id, 'pos_enabled', to_jsonb(false)),
(p_company_id, 'pos_require_shift', to_jsonb(true)),
(p_company_id, 'pos_allowed_payment_methods', to_jsonb(ARRAY['cash','card','wallet'])),
(p_company_id, 'pos_default_payment_method', to_jsonb('cash'::text)),
(p_company_id, 'pos_allow_mixed_payment', to_jsonb(true)),
(p_company_id, 'pos_print_receipt_auto', to_jsonb(true)),
(p_company_id, 'pos_allow_returns', to_jsonb(true)),
(p_company_id, 'pos_return_within_days', to_jsonb(14)),
(p_company_id, 'pos_max_discount_rate', to_jsonb(20)),
(p_company_id, 'pos_discount_require_approval_above', to_jsonb(10)),
(p_company_id, 'pos_numbering_prefix', to_jsonb('POS-'::text)),
(p_company_id, 'pos_session_numbering_prefix', to_jsonb('SES-'::text)),
(p_company_id, 'pos_barcode_search_enabled', to_jsonb(true)),
(p_company_id, 'pos_promotions_enabled', to_jsonb(true)),
(p_company_id, 'pos_drawer_variance_tolerance', to_jsonb(5))
ON CONFLICT (company_id, key) DO NOTHING;
INSERT INTO public.settings (company_id, key, value) VALUES
(p_company_id, 'crm_enabled', to_jsonb(false)),
(p_company_id, 'crm_default_lead_source', to_jsonb('website'::text)),
(p_company_id, 'crm_lead_auto_assignment', to_jsonb(true)),
(p_company_id, 'crm_lead_score_enabled', to_jsonb(true)),
(p_company_id, 'crm_lead_score_hot_threshold', to_jsonb(80)),
(p_company_id, 'crm_lead_score_warm_threshold', to_jsonb(50)),
(p_company_id, 'crm_lead_score_cold_threshold', to_jsonb(20)),
(p_company_id, 'crm_opportunity_auto_close_days', to_jsonb(90)),
(p_company_id, 'crm_activity_reminder_enabled', to_jsonb(true)),
(p_company_id, 'crm_activity_reminder_minutes_before', to_jsonb(30)),
(p_company_id, 'crm_follow_up_default_days', to_jsonb(7)),
(p_company_id, 'crm_convert_lead_auto_create_customer', to_jsonb(true)),
(p_company_id, 'crm_duplicate_detection_enabled', to_jsonb(true)),
(p_company_id, 'crm_numbering_lead_prefix', to_jsonb('LD-'::text)),
(p_company_id, 'crm_numbering_opportunity_prefix', to_jsonb('OPP-'::text)),
(p_company_id, 'crm_lost_reason_required', to_jsonb(true))
ON CONFLICT (company_id, key) DO NOTHING;
PERFORM public.fn_seed_crm_opportunity_stages(p_company_id);
INSERT INTO public.company_modules (company_id, module_id, is_enabled, activation_source)
SELECT p_company_id, id, true, 'preset'
FROM public.modules
WHERE code IN ('budgeting', 'pos', 'crm')
ON CONFLICT (company_id, module_id) DO UPDATE SET is_enabled = true, updated_at = now();
END;
$$;

-- ═══════════════════════════════════════════════════════════════
-- 9) دوال CRM
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_convert_lead_to_customer(
p_lead_id uuid,
p_actor_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
v_lead RECORD;
v_customer_id uuid;
BEGIN
SELECT * INTO v_lead FROM leads WHERE id = p_lead_id;
IF v_lead IS NULL THEN
RAISE EXCEPTION 'Lead % not found', p_lead_id;
END IF;
IF v_lead.lead_status = 'converted' THEN
RAISE EXCEPTION 'Lead % is already converted', v_lead.lead_number;
END IF;
INSERT INTO customers (
company_id, name, email, phone, address, tax_number, is_active
) VALUES (
v_lead.company_id,
COALESCE(v_lead.company_name, v_lead.full_name),
v_lead.email,
COALESCE(v_lead.mobile, v_lead.phone),
v_lead.address,
NULL,
true
) RETURNING id INTO v_customer_id;
UPDATE leads
SET lead_status = 'converted',
converted_to_customer_id = v_customer_id,
converted_at = now(),
converted_by = p_actor_id,
updated_at = now()
WHERE id = p_lead_id;
RETURN v_customer_id;
END;
$$;
COMMENT ON FUNCTION public.fn_convert_lead_to_customer IS 'تحويل Lead إلى Customer';

CREATE OR REPLACE FUNCTION public.fn_move_opportunity_to_stage(
p_opportunity_id uuid,
p_new_stage_id uuid,
p_actor_id uuid DEFAULT NULL,
p_notes text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
v_opportunity RECORD;
v_new_stage RECORD;
BEGIN
SELECT * INTO v_opportunity FROM sales_opportunities WHERE id = p_opportunity_id;
IF v_opportunity IS NULL THEN
RAISE EXCEPTION 'Opportunity % not found', p_opportunity_id;
END IF;
SELECT * INTO v_new_stage FROM opportunity_stages WHERE id = p_new_stage_id;
IF v_new_stage IS NULL THEN
RAISE EXCEPTION 'Stage % not found', p_new_stage_id;
END IF;
UPDATE sales_opportunities
SET stage_id = p_new_stage_id,
probability_percentage = v_new_stage.probability_percentage,
status = CASE
WHEN v_new_stage.is_won_stage THEN 'won'
WHEN v_new_stage.is_lost_stage THEN 'lost'
ELSE v_opportunity.status
END,
actual_close_date = CASE
WHEN v_new_stage.is_won_stage OR v_new_stage.is_lost_stage THEN CURRENT_DATE
ELSE v_opportunity.actual_close_date
END,
updated_at = now()
WHERE id = p_opportunity_id;
INSERT INTO crm_activities (
company_id, activity_type, activity_date, subject, description,
opportunity_id, assigned_to, created_by, status
) VALUES (
v_opportunity.company_id, 'task', now(),
'Stage Change: ' || v_new_stage.stage_name,
COALESCE(p_notes, 'Moved from previous stage'),
p_opportunity_id, p_actor_id, p_actor_id, 'completed'
);
END;
$$;
COMMENT ON FUNCTION public.fn_move_opportunity_to_stage IS 'نقل فرصة بيعية إلى مرحلة جديدة';

CREATE OR REPLACE FUNCTION public.fn_calculate_lead_score(
p_lead_id uuid
) RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
v_lead RECORD;
v_score integer := 0;
BEGIN
SELECT * INTO v_lead FROM leads WHERE id = p_lead_id;
IF v_lead IS NULL THEN
RAISE EXCEPTION 'Lead % not found', p_lead_id;
END IF;
CASE v_lead.lead_source
WHEN 'referral' THEN v_score := v_score + 20;
WHEN 'website' THEN v_score := v_score + 15;
WHEN 'event' THEN v_score := v_score + 10;
ELSE v_score := v_score + 5;
END CASE;
IF v_lead.company_size = 'enterprise' THEN
v_score := v_score + 25;
ELSIF v_lead.company_size = 'medium' THEN
v_score := v_score + 15;
ELSIF v_lead.company_size = 'small' THEN
v_score := v_score + 10;
END IF;
IF v_lead.annual_revenue > 1000000 THEN
v_score := v_score + 20;
ELSIF v_lead.annual_revenue > 100000 THEN
v_score := v_score + 10;
END IF;
IF v_lead.last_contact_date IS NOT NULL THEN
v_score := v_score + 10;
END IF;
IF v_lead.priority = 'urgent' THEN
v_score := v_score + 15;
ELSIF v_lead.priority = 'high' THEN
v_score := v_score + 10;
END IF;
v_score := LEAST(v_score, 100);
UPDATE leads
SET lead_score = v_score,
updated_at = now()
WHERE id = p_lead_id;
RETURN v_score;
END;
$$;
COMMENT ON FUNCTION public.fn_calculate_lead_score IS 'حساب Lead Score تلقائياً';

-- ═══════════════════════════════════════════════════════════════
-- 10) Views
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE VIEW public.v_sales_pipeline AS
SELECT
so.company_id,
os.id AS stage_id,
os.stage_name,
os.stage_order,
os.probability_percentage,
COUNT(so.id) AS opportunity_count,
COALESCE(SUM(so.expected_revenue), 0) AS total_expected_revenue,
COALESCE(SUM(so.weighted_revenue), 0) AS total_weighted_revenue,
COALESCE(AVG(so.probability_percentage), 0) AS avg_probability
FROM sales_opportunities so
JOIN opportunity_stages os ON os.id = so.stage_id
WHERE so.status = 'open'
GROUP BY so.company_id, os.id, os.stage_name, os.stage_order, os.probability_percentage
ORDER BY os.stage_order;
COMMENT ON VIEW public.v_sales_pipeline IS 'ملخص خط الأنابيب البيعي';

CREATE OR REPLACE VIEW public.v_budget_summary AS
SELECT
b.id AS budget_id,
b.company_id,
b.budget_number,
b.name AS budget_name,
b.fiscal_year_id,
b.budget_type,
b.start_date,
b.end_date,
b.total_budget,
b.status,
COALESCE(SUM(bi.budgeted_amount), 0) AS total_budgeted,
COALESCE(SUM(bi.actual_amount), 0) AS total_actual,
COALESCE(SUM(bi.variance_amount), 0) AS total_variance,
CASE
WHEN COALESCE(SUM(bi.budgeted_amount), 0) > 0
THEN ROUND((COALESCE(SUM(bi.actual_amount), 0) / SUM(bi.budgeted_amount)) * 100, 2)
ELSE 0
END AS execution_percentage
FROM budgets b
LEFT JOIN budget_items bi ON bi.budget_id = b.id
GROUP BY b.id, b.company_id, b.budget_number, b.name, b.fiscal_year_id,
b.budget_type, b.start_date, b.end_date, b.total_budget, b.status;
COMMENT ON VIEW public.v_budget_summary IS 'ملخص تنفيذ الميزانية';

CREATE OR REPLACE VIEW public.v_pos_daily_summary AS
SELECT
ps.company_id,
ps.cash_register_id,
ps.opened_at::date AS transaction_date,
COUNT(pt.id) AS total_transactions,
COALESCE(SUM(pt.total), 0) AS total_sales,
COALESCE(SUM(pt.discount_amount), 0) AS total_discounts,
COALESCE(SUM(pt.tax_total), 0) AS total_tax,
COALESCE(SUM(CASE WHEN pt.payment_method = 'cash' THEN pt.total ELSE 0 END), 0) AS cash_sales,
COALESCE(SUM(CASE WHEN pt.payment_method = 'card' THEN pt.total ELSE 0 END), 0) AS card_sales
FROM pos_sessions ps
LEFT JOIN pos_transactions pt ON pt.pos_session_id = ps.id AND pt.status = 'completed'
GROUP BY ps.company_id, ps.cash_register_id, ps.opened_at::date;
COMMENT ON VIEW public.v_pos_daily_summary IS 'ملخص مبيعات POS اليومية';

-- ═══════════════════════════════════════════════════════════════
-- 11) Seed: Modules + Permissions
-- ═══════════════════════════════════════════════════════════════
INSERT INTO public.modules (code, name, name_en, description, category, is_core, is_active, sort_order) VALUES
('crm',        'إدارة علاقات العملاء', 'CRM',        'إدارة العملاء المحتملين والفرص البيعية', 'operational', false, true, 50),
('budgeting',  'الميزانيات',            'Budgeting',  'التخطيط والميزانيات المالية',          'operational', false, true, 51),
('pos',        'نقاط البيع',            'POS',        'نقاط البيع والورشديات',                'operational', false, true, 52)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.permissions (code, name, module) VALUES
('crm.view',                 'عرض CRM',                 'crm'),
('crm.leads.view',           'عرض العملاء المحتملين',   'crm'),
('crm.leads.manage',         'إدارة العملاء المحتملين', 'crm'),
('crm.opportunities.view',   'عرض الفرص البيعية',       'crm'),
('crm.opportunities.manage', 'إدارة الفرص البيعية',     'crm'),
('crm.activities.view',      'عرض الأنشطة',             'crm'),
('crm.activities.manage',    'إدارة الأنشطة',           'crm'),
('budgeting.view',           'عرض الميزانيات',          'budgeting'),
('budgeting.manage',         'إدارة الميزانيات',        'budgeting'),
('budgeting.approve',        'اعتماد الميزانيات',       'budgeting'),
('pos.view',                 'عرض نقاط البيع',          'pos'),
('pos.operate',              'تشغيل نقاط البيع',        'pos'),
('pos.manage_sessions',      'إدارة الجلسات',           'pos'),
('pos.void_transaction',     'إلغاء معاملة',            'pos'),
('pos.refund',               'المرتجعات',               'pos'),
('pos.promotions.manage',    'إدارة العروض',            'pos')
ON CONFLICT (code) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════
-- 12) أعمدة الربط المحاسبي (من 003)
-- ═══════════════════════════════════════════════════════════════
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS warehouse_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS currency_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS exchange_rate numeric(18,6) DEFAULT 1 NOT NULL;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS cost_center_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS cash_register_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS bank_account_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS journal_entry_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS cogs_journal_entry_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS payment_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS reversal_journal_entry_id uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS total_cost numeric(14,2) DEFAULT 0 NOT NULL;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS idempotency_key varchar(100);
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS voided_by uuid;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS void_reason text;
-- بنود: التكلفة والوحدة الأساسية
ALTER TABLE public.pos_transaction_items ADD COLUMN IF NOT EXISTS conversion_factor numeric(14,6) DEFAULT 1 NOT NULL;
ALTER TABLE public.pos_transaction_items ADD COLUMN IF NOT EXISTS base_quantity numeric(14,3);
ALTER TABLE public.pos_transaction_items ADD COLUMN IF NOT EXISTS unit_cost numeric(14,2) DEFAULT 0 NOT NULL;
ALTER TABLE public.pos_transaction_items ADD COLUMN IF NOT EXISTS total_cost numeric(14,2) DEFAULT 0 NOT NULL;
-- الجلسات: المستودع + تفصيل النقدي (لحساب الدرج الصحيح)
ALTER TABLE public.pos_sessions ADD COLUMN IF NOT EXISTS warehouse_id uuid;
ALTER TABLE public.pos_sessions ADD COLUMN IF NOT EXISTS total_cash numeric(14,2) DEFAULT 0 NOT NULL;
ALTER TABLE public.pos_sessions ADD COLUMN IF NOT EXISTS total_cash_in numeric(14,2) DEFAULT 0 NOT NULL;
ALTER TABLE public.pos_sessions ADD COLUMN IF NOT EXISTS total_cash_out numeric(14,2) DEFAULT 0 NOT NULL;

-- ═══════════════════════════════════════════════════════════════
-- 13) جدول الدفعات المسحوبة (من 003)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pos_transaction_item_batches (
id uuid DEFAULT gen_random_uuid() NOT NULL,
company_id uuid NOT NULL,
item_id uuid NOT NULL,
batch_id uuid NOT NULL,
quantity numeric(14,3) NOT NULL,
unit_cost numeric(14,2) DEFAULT 0 NOT NULL,
total_cost numeric(14,2) DEFAULT 0 NOT NULL,
stock_movement_id uuid,
CONSTRAINT ptib_pkey PRIMARY KEY (id),
CONSTRAINT ptib_qty_pos CHECK (quantity > 0)
);
CREATE INDEX IF NOT EXISTS idx_ptib_item  ON public.pos_transaction_item_batches(item_id);
CREATE INDEX IF NOT EXISTS idx_ptib_batch ON public.pos_transaction_item_batches(batch_id);

-- ═══════════════════════════════════════════════════════════════
-- 14) مفاتيح الربط المحاسبي + فهارس الحماية (من 003 — idempotent)
-- ═══════════════════════════════════════════════════════════════
DO $$
BEGIN
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ptib_company_fkey') THEN
ALTER TABLE public.pos_transaction_item_batches ADD CONSTRAINT ptib_company_fkey
FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE CASCADE;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ptib_item_fkey') THEN
ALTER TABLE public.pos_transaction_item_batches ADD CONSTRAINT ptib_item_fkey
FOREIGN KEY (item_id) REFERENCES public.pos_transaction_items(id) ON DELETE CASCADE;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ptib_batch_fkey') THEN
ALTER TABLE public.pos_transaction_item_batches ADD CONSTRAINT ptib_batch_fkey
FOREIGN KEY (batch_id) REFERENCES public.product_batches(id) ON DELETE RESTRICT;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ptib_movement_fkey') THEN
ALTER TABLE public.pos_transaction_item_batches ADD CONSTRAINT ptib_movement_fkey
FOREIGN KEY (stock_movement_id) REFERENCES public.stock_movements(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_warehouse_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_warehouse_fkey
FOREIGN KEY (warehouse_id) REFERENCES public.warehouses(id) ON DELETE RESTRICT;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_currency_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_currency_fkey
FOREIGN KEY (currency_id) REFERENCES public.currencies(id) ON DELETE RESTRICT;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_cost_center_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_cost_center_fkey
FOREIGN KEY (cost_center_id) REFERENCES public.cost_centers(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_register_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_register_fkey
FOREIGN KEY (cash_register_id) REFERENCES public.cash_registers(id) ON DELETE RESTRICT;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_bank_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_bank_fkey
FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON DELETE RESTRICT;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_je_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_je_fkey
FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_cogs_je_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_cogs_je_fkey
FOREIGN KEY (cogs_journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_payment_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_payment_fkey
FOREIGN KEY (payment_id) REFERENCES public.payments(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_reversal_je_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_reversal_je_fkey
FOREIGN KEY (reversal_journal_entry_id) REFERENCES public.journal_entries(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_voided_by_fkey') THEN
ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_voided_by_fkey
FOREIGN KEY (voided_by) REFERENCES public.users(id) ON DELETE SET NULL;
END IF;
IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_sess_warehouse_fkey') THEN
ALTER TABLE public.pos_sessions ADD CONSTRAINT pos_sess_warehouse_fkey
FOREIGN KEY (warehouse_id) REFERENCES public.warehouses(id) ON DELETE SET NULL;
END IF;
END $$;
-- حماية: جلسة واحدة مفتوحة لكل صندوق + منع تكرار المعاملة
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_sessions_one_open
ON public.pos_sessions(cash_register_id) WHERE status = 'open';
CREATE UNIQUE INDEX IF NOT EXISTS uq_pos_tx_idempotency
ON public.pos_transactions(company_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pos_tx_je      ON public.pos_transactions(journal_entry_id);
CREATE INDEX IF NOT EXISTS idx_pos_tx_payment ON public.pos_transactions(payment_id);

-- ═══════════════════════════════════════════════════════════════
-- 15) حذف دوال POS القديمة المعطوبة (حماية لقواعد قديمة — المنطق الآن في Node)
-- ═══════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS public.fn_create_pos_transaction(uuid, uuid, jsonb, numeric, character varying, numeric, uuid);
DROP FUNCTION IF EXISTS public.fn_recalculate_pos_transaction_totals(uuid);

-- ═══════════════════════════════════════════════════════════════
-- 16) دالة تحديث الفعلي للميزانية (النسخة المصلحة من 003)
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_update_budget_actual_from_journal(
p_company_id uuid,
p_budget_id  uuid DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
v_item   RECORD;
v_actual numeric(18,2);
v_month  date;
v_m_act  numeric(18,2);
v_count  integer := 0;
BEGIN
FOR v_item IN
SELECT bi.id, bi.item_type, bi.account_id, bi.cost_center_id,
b.id AS budget_id, b.start_date, b.end_date
FROM budget_items bi
JOIN budgets b ON b.id = bi.budget_id
WHERE bi.company_id = p_company_id
AND b.status = 'active'
AND bi.account_id IS NOT NULL
AND (p_budget_id IS NULL OR b.id = p_budget_id)
LOOP
-- الفعلي التراكمي خلال فترة الميزانية
SELECT COALESCE(SUM(
CASE WHEN v_item.item_type = 'revenue'
THEN jel.credit - jel.debit
ELSE jel.debit  - jel.credit END), 0)
INTO v_actual
FROM journal_entry_lines jel
JOIN journal_entries je ON je.id = jel.journal_entry_id
WHERE je.company_id = p_company_id
AND je.status = 'posted'
AND COALESCE(je.source_type,'') <> 'period_closing'
AND je.entry_date BETWEEN v_item.start_date AND v_item.end_date
AND jel.account_id = v_item.account_id
AND (v_item.cost_center_id IS NULL OR jel.cost_center_id = v_item.cost_center_id);
    UPDATE budget_items
       SET actual_amount = GREATEST(0, ROUND(v_actual, 2)),
           updated_at = now()
     WHERE id = v_item.id;
    -- التوزيع الشهري الفعلي
    v_month := date_trunc('month', v_item.start_date)::date;
    WHILE v_month <= v_item.end_date LOOP
        SELECT COALESCE(SUM(
                 CASE WHEN v_item.item_type = 'revenue'
                      THEN jel.credit - jel.debit
                      ELSE jel.debit  - jel.credit END), 0)
          INTO v_m_act
          FROM journal_entry_lines jel
          JOIN journal_entries je ON je.id = jel.journal_entry_id
         WHERE je.company_id = p_company_id
           AND je.status = 'posted'
           AND COALESCE(je.source_type,'') <> 'period_closing'
           AND je.entry_date >= GREATEST(v_month, v_item.start_date)
           AND je.entry_date <= LEAST((v_month + interval '1 month - 1 day')::date, v_item.end_date)
           AND jel.account_id = v_item.account_id
           AND (v_item.cost_center_id IS NULL OR jel.cost_center_id = v_item.cost_center_id);
        INSERT INTO budget_period_allocations
            (company_id, budget_item_id, period_year, period_month, allocated_amount, actual_amount)
        VALUES
            (p_company_id, v_item.id,
             EXTRACT(YEAR FROM v_month)::int, EXTRACT(MONTH FROM v_month)::int,
             0, GREATEST(0, ROUND(v_m_act, 2)))
        ON CONFLICT (budget_item_id, period_year, period_month)
        DO UPDATE SET actual_amount = EXCLUDED.actual_amount, updated_at = now();
        v_month := (v_month + interval '1 month')::date;
    END LOOP;
    v_count := v_count + 1;
END LOOP;
RETURN v_count;
END;
$$;

-- ═══════════════════════════════════════════════════════════════
-- 17) التوزيع الشهري المصحح (النسخة المصلحة من 003 — أوزان مطبّعة)
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_generate_budget_period_allocations(
p_budget_id uuid,
p_method    character varying DEFAULT 'equal'
) RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
v_b       RECORD;
v_item    RECORD;
v_months  integer;
v_weights numeric[];
v_sum     numeric;
v_i       integer;
v_amt     numeric(18,2);
v_acc     numeric(18,2);
v_m       date;
v_count   integer := 0;
BEGIN
SELECT * INTO v_b FROM budgets WHERE id = p_budget_id;
IF v_b IS NULL THEN
RAISE EXCEPTION 'Budget % not found', p_budget_id;
END IF;
v_months := ((EXTRACT(YEAR FROM v_b.end_date) - EXTRACT(YEAR FROM v_b.start_date)) * 12
             + (EXTRACT(MONTH FROM v_b.end_date) - EXTRACT(MONTH FROM v_b.start_date)) + 1)::int;
IF v_months < 1 THEN v_months := 1; END IF;

v_weights := ARRAY[]::numeric[];
v_sum := 0;
FOR v_i IN 1..v_months LOOP
    v_weights[v_i] := CASE p_method
        WHEN 'front_loaded' THEN (v_months - v_i + 1)::numeric
        WHEN 'back_loaded'  THEN v_i::numeric
        ELSE 1 END;
    v_sum := v_sum + v_weights[v_i];
END LOOP;

DELETE FROM budget_period_allocations
 WHERE budget_item_id IN (SELECT id FROM budget_items WHERE budget_id = p_budget_id);

FOR v_item IN SELECT * FROM budget_items WHERE budget_id = p_budget_id LOOP
    v_acc := 0;
    v_m := date_trunc('month', v_b.start_date)::date;
    FOR v_i IN 1..v_months LOOP
        IF v_i = v_months THEN
            v_amt := ROUND(v_item.budgeted_amount - v_acc, 2);   -- الباقي للشهر الأخير
        ELSE
            v_amt := ROUND(v_item.budgeted_amount * v_weights[v_i] / v_sum, 2);
        END IF;
        v_acc := v_acc + v_amt;

        INSERT INTO budget_period_allocations
            (company_id, budget_item_id, period_year, period_month, allocated_amount)
        VALUES
            (v_b.company_id, v_item.id,
             EXTRACT(YEAR FROM v_m)::int, EXTRACT(MONTH FROM v_m)::int, GREATEST(0, v_amt));

        v_m := (v_m + interval '1 month')::date;
        v_count := v_count + 1;
    END LOOP;
END LOOP;

RETURN v_count;
END;
$$;

-- اختياري: تطبيق الإعدادات وتفعيل الوحدات على الشركات الموجودة (يبقى معلّق مثل الأصل)
-- DO $$ DECLARE comp RECORD; BEGIN FOR comp IN SELECT id FROM public.companies LOOP PERFORM public.fn_initialize_module_settings_and_seeds(comp.id); END LOOP; END $$;

COMMIT;
-- ============================================================================
-- نهاية الملف الموحّد النهائي — 16 جدول | 11 دالة | 3 Views | صفر تكرار
-- ============================================================================