-- =====================================================================
-- دورة مستندات المبيعات والمشتريات (Updated: 2026-12-02 - v2)
-- متوافق مع databaseOnixEdresSchema_2026_12_01.sql
-- ملاحظة: conversion_factor في جميع الجداول يمثل (وحدة البند -> الوحدة الأساسية)
--        أي أن: base_quantity = quantity * conversion_factor
-- =====================================================================

-- =====================================================================
-- 1) طلبات الشراء الداخلية (Purchase Requests)
-- =====================================================================
CREATE TABLE public.purchase_requests (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    request_number character varying(50) NOT NULL,
    request_date date DEFAULT CURRENT_DATE NOT NULL,
    required_date date,
    branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
    department_id uuid REFERENCES public.departments(id) ON DELETE SET NULL,
    warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE SET NULL,
    cost_center_id uuid REFERENCES public.cost_centers(id) ON DELETE SET NULL,
    project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
    requested_by uuid NOT NULL REFERENCES public.users(id),
    priority character varying(20) DEFAULT 'normal'::character varying NOT NULL,
    estimated_total numeric(14,2) DEFAULT 0 NOT NULL,
    currency_id uuid NOT NULL REFERENCES public.currencies(id),
    purpose text,
    notes text,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    approval_request_id uuid REFERENCES public.approval_requests(id) ON DELETE SET NULL,
    approved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    approved_at timestamp with time zone,
    rejected_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT pr_company_number_unique UNIQUE (company_id, request_number),
    CONSTRAINT pr_priority_check CHECK ((priority)::text = ANY (ARRAY['low', 'normal', 'high', 'urgent'])),
    CONSTRAINT pr_status_check CHECK ((status)::text = ANY (ARRAY['draft', 'pending_approval', 'approved', 'returned_for_edit', 'rejected', 'rfq_created', 'partially_ordered', 'ordered', 'closed', 'cancelled'])),
    CONSTRAINT pr_dates_check CHECK (required_date IS NULL OR required_date >= request_date),
    CONSTRAINT pr_est_total_non_neg CHECK (estimated_total >= 0)
);

COMMENT ON COLUMN public.purchase_requests.estimated_total IS 'يتم تحديثه تلقائياً عبر المشغّل trg_pri_sync_pr_total من مجموع estimated_line_total للبنود';

CREATE TABLE public.purchase_request_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    purchase_request_id uuid NOT NULL REFERENCES public.purchase_requests(id) ON DELETE CASCADE,
    product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT,
    description text NOT NULL,
    unit_id uuid REFERENCES public.units(id) ON DELETE RESTRICT,
    conversion_factor numeric(14,6) DEFAULT 1 NOT NULL,
    requested_quantity numeric(14,3) NOT NULL,
    ordered_quantity numeric(14,3) DEFAULT 0 NOT NULL,
    estimated_unit_price numeric(14,2) DEFAULT 0 NOT NULL,
    estimated_line_total numeric(14,2) GENERATED ALWAYS AS (round(requested_quantity * estimated_unit_price, 2)) STORED,
    cost_center_id uuid REFERENCES public.cost_centers(id) ON DELETE SET NULL,
    notes text,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT pri_qty_check CHECK (requested_quantity > 0 AND ordered_quantity >= 0 AND conversion_factor > 0 AND estimated_unit_price >= 0)
);

COMMENT ON COLUMN public.purchase_request_items.conversion_factor IS 'عدد الوحدات الأساسية في وحدة البند (base_quantity = requested_quantity * conversion_factor)';

CREATE INDEX idx_pr_company_status ON public.purchase_requests (company_id, status, request_date DESC);
CREATE INDEX idx_pr_project ON public.purchase_requests (company_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX idx_pr_requested_by ON public.purchase_requests (company_id, requested_by);
CREATE INDEX idx_pri_pr ON public.purchase_request_items (purchase_request_id, sort_order);

CREATE TRIGGER trg_pr_updated_at BEFORE UPDATE ON public.purchase_requests FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_pr_audit AFTER INSERT OR UPDATE OR DELETE ON public.purchase_requests FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_pri_updated_at BEFORE UPDATE ON public.purchase_request_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- =====================================================================
-- 2) طلبات عروض الأسعار من الموردين (RFQs & Supplier Quotes)
-- =====================================================================
CREATE TABLE public.rfqs (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    rfq_number character varying(50) NOT NULL,
    rfq_date date DEFAULT CURRENT_DATE NOT NULL,
    submission_deadline date,
    purchase_request_id uuid REFERENCES public.purchase_requests(id) ON DELETE SET NULL,
    branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
    warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE SET NULL,
    cost_center_id uuid REFERENCES public.cost_centers(id) ON DELETE SET NULL,
    project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
    currency_id uuid NOT NULL REFERENCES public.currencies(id),
    title character varying(200) NOT NULL,
    terms text,
    notes text,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    awarded_quote_id uuid,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    closed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT rfq_company_number_unique UNIQUE (company_id, rfq_number),
    CONSTRAINT rfq_status_check CHECK ((status)::text = ANY (ARRAY['draft', 'sent', 'evaluating', 'awarded', 'closed', 'cancelled'])),
    CONSTRAINT rfq_dates_check CHECK (submission_deadline IS NULL OR submission_deadline >= rfq_date)
);

CREATE TABLE public.rfq_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    rfq_id uuid NOT NULL REFERENCES public.rfqs(id) ON DELETE CASCADE,
    pr_item_id uuid REFERENCES public.purchase_request_items(id) ON DELETE SET NULL,
    product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT,
    description text NOT NULL,
    unit_id uuid REFERENCES public.units(id) ON DELETE RESTRICT,
    conversion_factor numeric(14,6) DEFAULT 1 NOT NULL,
    quantity numeric(14,3) NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT rfqi_qty_check CHECK (quantity > 0 AND conversion_factor > 0)
);

COMMENT ON COLUMN public.rfq_items.conversion_factor IS 'عدد الوحدات الأساسية في وحدة البند (base_quantity = quantity * conversion_factor)';

CREATE TABLE public.rfq_quotes (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    rfq_id uuid NOT NULL REFERENCES public.rfqs(id) ON DELETE CASCADE,
    supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
    supplier_quote_ref character varying(100),
    quote_date date DEFAULT CURRENT_DATE NOT NULL,
    valid_until date,
    currency_id uuid NOT NULL REFERENCES public.currencies(id),
    exchange_rate numeric(18,6) DEFAULT 1 NOT NULL,
    delivery_lead_days integer DEFAULT 0 NOT NULL,
    payment_terms_days integer DEFAULT 30 NOT NULL,
    subtotal numeric(14,2) DEFAULT 0 NOT NULL,
    discount_rate numeric(5,2) DEFAULT 0 NOT NULL,
    discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
    tax_total numeric(14,2) DEFAULT 0 NOT NULL,
    total numeric(14,2) DEFAULT 0 NOT NULL,
    is_winner boolean DEFAULT false NOT NULL,
    status character varying(20) DEFAULT 'invited'::character varying NOT NULL,
    notes text,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT rfqq_unique_supplier UNIQUE (rfq_id, supplier_id),
    CONSTRAINT rfqq_status_check CHECK ((status)::text = ANY (ARRAY['invited', 'received', 'shortlisted', 'awarded', 'rejected', 'declined'])),
    CONSTRAINT rfqq_amounts_check CHECK (exchange_rate > 0 AND subtotal >= 0 AND discount_rate >= 0 AND discount_rate <= 100 AND discount_amount >= 0 AND discount_amount <= subtotal AND tax_total >= 0 AND total >= 0 AND delivery_lead_days >= 0 AND payment_terms_days >= 0),
    CONSTRAINT rfqq_totals_consistency CHECK (ABS(total - (subtotal - discount_amount + tax_total)) <= 0.01)
);

ALTER TABLE public.rfqs
    ADD CONSTRAINT rfqs_awarded_quote_fkey FOREIGN KEY (awarded_quote_id) REFERENCES public.rfq_quotes(id) ON DELETE SET NULL;

CREATE TABLE public.rfq_quote_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    rfq_quote_id uuid NOT NULL REFERENCES public.rfq_quotes(id) ON DELETE CASCADE,
    rfq_item_id uuid NOT NULL REFERENCES public.rfq_items(id) ON DELETE CASCADE,
    product_id uuid REFERENCES public.products(id) ON DELETE RESTRICT,
    quantity numeric(14,3) NOT NULL,
    unit_price numeric(14,2) NOT NULL,
    discount_rate numeric(5,2) DEFAULT 0 NOT NULL,
    discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
    tax_rate numeric(5,2) DEFAULT 0 NOT NULL,
    tax_amount numeric(14,2) DEFAULT 0 NOT NULL,
    line_total numeric(14,2) NOT NULL,
    notes text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT rfqqi_unique_item UNIQUE (rfq_quote_id, rfq_item_id),
    CONSTRAINT rfqqi_check CHECK (quantity > 0 AND unit_price >= 0 AND discount_rate >= 0 AND discount_rate <= 100 AND discount_amount >= 0 AND tax_rate >= 0 AND tax_rate <= 100 AND line_total >= 0)
);

COMMENT ON COLUMN public.rfq_quote_items.quantity IS 'يمكن أن تكون أقل من كمية rfq_items لدعم التوريد/الطلب الجزئي المقصود';

CREATE INDEX idx_rfqs_company_status ON public.rfqs (company_id, status, rfq_date DESC);
CREATE INDEX idx_rfqs_pr ON public.rfqs (purchase_request_id) WHERE purchase_request_id IS NOT NULL;
CREATE INDEX idx_rfq_items_rfq ON public.rfq_items (rfq_id, sort_order);
CREATE INDEX idx_rfq_quotes_rfq ON public.rfq_quotes (rfq_id, total ASC);
CREATE INDEX idx_rfqq_valid_until ON public.rfq_quotes (company_id, valid_until) WHERE valid_until IS NOT NULL AND status IN ('received', 'shortlisted');
CREATE INDEX idx_rfq_quote_items_quote ON public.rfq_quote_items (rfq_quote_id);

CREATE TRIGGER trg_rfqs_updated_at BEFORE UPDATE ON public.rfqs FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_rfqs_audit AFTER INSERT OR UPDATE OR DELETE ON public.rfqs FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_rfqi_updated_at BEFORE UPDATE ON public.rfq_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_rfqq_updated_at BEFORE UPDATE ON public.rfq_quotes FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_rfqq_audit AFTER INSERT OR UPDATE OR DELETE ON public.rfq_quotes FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_rfqqi_updated_at BEFORE UPDATE ON public.rfq_quote_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- =====================================================================
-- 3) عروض الأسعار للعملاء (Sales Quotations)
-- =====================================================================
CREATE TABLE public.sales_quotations (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    quotation_number character varying(50) NOT NULL,
    revision_no integer DEFAULT 1 NOT NULL,
    parent_quotation_id uuid REFERENCES public.sales_quotations(id) ON DELETE SET NULL,
    quotation_date date DEFAULT CURRENT_DATE NOT NULL,
    valid_until date NOT NULL,
    customer_id uuid REFERENCES public.customers(id) ON DELETE RESTRICT,
    prospect_name character varying(200),
    prospect_phone character varying(50),
    prospect_email character varying(255),
    warehouse_id uuid REFERENCES public.warehouses(id) ON DELETE SET NULL,
    branch_id uuid REFERENCES public.branches(id) ON DELETE SET NULL,
    cost_center_id uuid REFERENCES public.cost_centers(id) ON DELETE SET NULL,
    project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
    salesperson_employee_id uuid REFERENCES public.employees(id) ON DELETE SET NULL,
    currency_id uuid NOT NULL REFERENCES public.currencies(id),
    exchange_rate numeric(18,6) DEFAULT 1 NOT NULL,
    subtotal numeric(14,2) DEFAULT 0 NOT NULL,
    discount_rate numeric(5,2) DEFAULT 0 NOT NULL,
    discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
    tax_total numeric(14,2) DEFAULT 0 NOT NULL,
    total numeric(14,2) DEFAULT 0 NOT NULL,
    payment_terms_days integer DEFAULT 0 NOT NULL,
    terms_and_conditions text,
    notes text,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    approval_request_id uuid REFERENCES public.approval_requests(id) ON DELETE SET NULL,
    converted_sales_order_id uuid REFERENCES public.sales_orders(id) ON DELETE SET NULL,
    sent_at timestamp with time zone,
    accepted_at timestamp with time zone,
    rejected_reason text,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT sq_company_number_unique UNIQUE (company_id, quotation_number),
    CONSTRAINT sq_revision_pos CHECK (revision_no >= 1),
    CONSTRAINT sq_customer_or_prospect CHECK (customer_id IS NOT NULL OR (prospect_name IS NOT NULL AND btrim(prospect_name) <> '')),
    CONSTRAINT sq_dates_check CHECK (valid_until >= quotation_date),
    CONSTRAINT sq_status_check CHECK ((status)::text = ANY (ARRAY['draft', 'pending_approval', 'approved', 'returned_for_edit', 'sent', 'accepted', 'converted', 'rejected', 'expired', 'cancelled'])),
    CONSTRAINT sq_amounts_check CHECK (exchange_rate > 0 AND subtotal >= 0 AND discount_rate >= 0 AND discount_rate <= 100 AND discount_amount >= 0 AND discount_amount <= subtotal AND tax_total >= 0 AND total >= 0 AND payment_terms_days >= 0),
    CONSTRAINT sq_totals_consistency CHECK (ABS(total - (subtotal - discount_amount + tax_total)) <= 0.01)
);

COMMENT ON COLUMN public.sales_quotations.approval_request_id IS 'يرتبط بمحرك الموافقات باستخدام document_type = ''sales_quote''';

CREATE TABLE public.sales_quotation_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    quotation_id uuid NOT NULL REFERENCES public.sales_quotations(id) ON DELETE CASCADE,
    product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    description text,
    unit_id uuid REFERENCES public.units(id) ON DELETE RESTRICT,
    conversion_factor numeric(14,6) DEFAULT 1 NOT NULL,
    quantity numeric(14,3) NOT NULL,
    bonus_quantity numeric(14,3) DEFAULT 0 NOT NULL,
    unit_price numeric(14,2) NOT NULL,
    discount_rate numeric(5,2) DEFAULT 0 NOT NULL,
    discount_amount numeric(14,2) DEFAULT 0 NOT NULL,
    net_unit_price numeric(14,2) DEFAULT 0 NOT NULL,
    tax_rate numeric(5,2) DEFAULT 0 NOT NULL,
    tax_amount numeric(14,2) DEFAULT 0 NOT NULL,
    line_total numeric(14,2) NOT NULL,
    cost_center_id uuid REFERENCES public.cost_centers(id) ON DELETE SET NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT sqi_check CHECK (quantity > 0 AND bonus_quantity >= 0 AND conversion_factor > 0 AND unit_price >= 0 AND discount_rate >= 0 AND discount_rate <= 100 AND discount_amount >= 0 AND tax_rate >= 0 AND tax_rate <= 100 AND line_total >= 0)
);

COMMENT ON COLUMN public.sales_quotation_items.conversion_factor IS 'عدد الوحدات الأساسية في وحدة البند (base_quantity = quantity * conversion_factor)';

CREATE INDEX idx_sq_company_status ON public.sales_quotations (company_id, status, quotation_date DESC);
CREATE INDEX idx_sq_customer ON public.sales_quotations (company_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX idx_sq_valid_until ON public.sales_quotations (company_id, valid_until) WHERE status IN ('draft', 'approved', 'sent', 'accepted');
CREATE INDEX idx_sqi_quotation ON public.sales_quotation_items (quotation_id, sort_order);

CREATE TRIGGER trg_sq_updated_at BEFORE UPDATE ON public.sales_quotations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_sq_audit AFTER INSERT OR UPDATE OR DELETE ON public.sales_quotations FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_sqi_updated_at BEFORE UPDATE ON public.sales_quotation_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- =====================================================================
-- 4) ربط التتبع في أوامر الشراء وأوامر البيع (Traceability)
-- =====================================================================
ALTER TABLE public.purchase_orders
    ADD COLUMN IF NOT EXISTS purchase_request_id uuid REFERENCES public.purchase_requests(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS rfq_id uuid REFERENCES public.rfqs(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS rfq_quote_id uuid REFERENCES public.rfq_quotes(id) ON DELETE SET NULL;

ALTER TABLE public.sales_orders
    ADD COLUMN IF NOT EXISTS quotation_id uuid REFERENCES public.sales_quotations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_po_pr ON public.purchase_orders (purchase_request_id) WHERE purchase_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_po_rfq ON public.purchase_orders (rfq_id) WHERE rfq_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_so_quotation ON public.sales_orders (quotation_id) WHERE quotation_id IS NOT NULL;


-- ضمن migration أو مباشرة
CREATE INDEX IF NOT EXISTS idx_so_quotation
  ON public.sales_orders (quotation_id)
  WHERE quotation_id IS NOT NULL;
  
-- =====================================================================
-- 5) مشغّلات العزل متعدد المستأجرين (Multi-Tenant Isolation) والاتساق
-- =====================================================================

-- أ) دالة مساعدة للتحقق من انتماء السجل لنفس الشركة
CREATE OR REPLACE FUNCTION public.fn_assert_same_company(
    p_table regclass,
    p_id uuid,
    p_company_id uuid,
    p_label text
) RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_exists boolean;
BEGIN
    IF p_id IS NULL THEN
        RETURN;
    END IF;

    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE id = $1 AND company_id = $2)', p_table)
       INTO v_exists
      USING p_id, p_company_id;

    IF NOT v_exists THEN
        RAISE EXCEPTION '% (%) does not belong to company %', p_label, p_id, p_company_id;
    END IF;
END;
$$;

-- ب) التحقق في purchase_requests
CREATE OR REPLACE FUNCTION public.fn_validate_pr_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.branches',          NEW.branch_id,           NEW.company_id, 'branch_id');
    PERFORM public.fn_assert_same_company('public.departments',       NEW.department_id,       NEW.company_id, 'department_id');
    PERFORM public.fn_assert_same_company('public.warehouses',        NEW.warehouse_id,        NEW.company_id, 'warehouse_id');
    PERFORM public.fn_assert_same_company('public.cost_centers',      NEW.cost_center_id,      NEW.company_id, 'cost_center_id');
    PERFORM public.fn_assert_same_company('public.projects',          NEW.project_id,          NEW.company_id, 'project_id');
    PERFORM public.fn_assert_same_company('public.approval_requests', NEW.approval_request_id, NEW.company_id, 'approval_request_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pr_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.purchase_requests
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_pr_company_refs();

-- ج) التحقق في purchase_request_items + مزامنة estimated_total تلقائياً
CREATE OR REPLACE FUNCTION public.fn_validate_pri_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.purchase_requests', NEW.purchase_request_id, NEW.company_id, 'purchase_request_id');
    PERFORM public.fn_assert_same_company('public.products',          NEW.product_id,          NEW.company_id, 'product_id');
    PERFORM public.fn_assert_same_company('public.units',             NEW.unit_id,             NEW.company_id, 'unit_id');
    PERFORM public.fn_assert_same_company('public.cost_centers',      NEW.cost_center_id,      NEW.company_id, 'cost_center_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pri_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.purchase_request_items
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_pri_company_refs();

CREATE OR REPLACE FUNCTION public.fn_sync_pr_estimated_total() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_pr_id uuid;
BEGIN
    v_pr_id := COALESCE(NEW.purchase_request_id, OLD.purchase_request_id);
    UPDATE public.purchase_requests pr
       SET estimated_total = COALESCE((
               SELECT SUM(pri.estimated_line_total)
                 FROM public.purchase_request_items pri
                WHERE pri.purchase_request_id = v_pr_id
           ), 0)
     WHERE pr.id = v_pr_id;
    RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE TRIGGER trg_pri_sync_pr_total
    AFTER INSERT OR UPDATE OF requested_quantity, estimated_unit_price OR DELETE ON public.purchase_request_items
    FOR EACH ROW EXECUTE FUNCTION public.fn_sync_pr_estimated_total();

-- د) التحقق في rfqs + ضبط حالة طلب الشراء تلقائياً إلى rfq_created عند الإنشاء
CREATE OR REPLACE FUNCTION public.fn_validate_rfq_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_pr_status character varying(20);
BEGIN
    PERFORM public.fn_assert_same_company('public.purchase_requests', NEW.purchase_request_id, NEW.company_id, 'purchase_request_id');
    PERFORM public.fn_assert_same_company('public.branches',          NEW.branch_id,           NEW.company_id, 'branch_id');
    PERFORM public.fn_assert_same_company('public.warehouses',        NEW.warehouse_id,        NEW.company_id, 'warehouse_id');
    PERFORM public.fn_assert_same_company('public.cost_centers',      NEW.cost_center_id,      NEW.company_id, 'cost_center_id');
    PERFORM public.fn_assert_same_company('public.projects',          NEW.project_id,          NEW.company_id, 'project_id');
    PERFORM public.fn_assert_same_company('public.rfq_quotes',        NEW.awarded_quote_id,    NEW.company_id, 'awarded_quote_id');

    IF TG_OP = 'INSERT' AND NEW.purchase_request_id IS NOT NULL THEN
        SELECT status INTO v_pr_status
          FROM public.purchase_requests
         WHERE id = NEW.purchase_request_id AND company_id = NEW.company_id;

        IF v_pr_status NOT IN ('approved', 'rfq_created', 'partially_ordered') THEN
            RAISE EXCEPTION 'Cannot create RFQ from purchase request in status %', v_pr_status;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_rfq_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.rfqs
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_rfq_company_refs();

CREATE OR REPLACE FUNCTION public.fn_rfq_sync_pr_status() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF NEW.purchase_request_id IS NOT NULL THEN
        UPDATE public.purchase_requests
           SET status = 'rfq_created'
         WHERE id = NEW.purchase_request_id
           AND company_id = NEW.company_id
           AND status = 'approved';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_rfq_sync_pr_status
    AFTER INSERT ON public.rfqs
    FOR EACH ROW EXECUTE FUNCTION public.fn_rfq_sync_pr_status();

-- هـ) التحقق في rfq_items
CREATE OR REPLACE FUNCTION public.fn_validate_rfq_item_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.rfqs',                   NEW.rfq_id,     NEW.company_id, 'rfq_id');
    PERFORM public.fn_assert_same_company('public.purchase_request_items', NEW.pr_item_id, NEW.company_id, 'pr_item_id');
    PERFORM public.fn_assert_same_company('public.products',               NEW.product_id, NEW.company_id, 'product_id');
    PERFORM public.fn_assert_same_company('public.units',                  NEW.unit_id,    NEW.company_id, 'unit_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_rfqi_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.rfq_items
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_rfq_item_company_refs();

-- و) التحقق في rfq_quotes
CREATE OR REPLACE FUNCTION public.fn_validate_rfq_quote_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.rfqs',      NEW.rfq_id,      NEW.company_id, 'rfq_id');
    PERFORM public.fn_assert_same_company('public.suppliers', NEW.supplier_id, NEW.company_id, 'supplier_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_rfqq_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.rfq_quotes
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_rfq_quote_company_refs();

-- ز) التحقق في rfq_quote_items (بما فيها تطابق rfq_id بين العرض والبند)
CREATE OR REPLACE FUNCTION public.fn_validate_rfq_quote_item_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_quote_rfq_id uuid;
    v_item_rfq_id  uuid;
BEGIN
    PERFORM public.fn_assert_same_company('public.rfq_quotes', NEW.rfq_quote_id, NEW.company_id, 'rfq_quote_id');
    PERFORM public.fn_assert_same_company('public.rfq_items',  NEW.rfq_item_id,  NEW.company_id, 'rfq_item_id');
    PERFORM public.fn_assert_same_company('public.products',   NEW.product_id,   NEW.company_id, 'product_id');

    SELECT rfq_id INTO v_quote_rfq_id FROM public.rfq_quotes WHERE id = NEW.rfq_quote_id;
    SELECT rfq_id INTO v_item_rfq_id  FROM public.rfq_items  WHERE id = NEW.rfq_item_id;

    IF v_quote_rfq_id IS DISTINCT FROM v_item_rfq_id THEN
        RAISE EXCEPTION 'rfq_item_id (%) does not belong to the same RFQ as rfq_quote_id (%)', NEW.rfq_item_id, NEW.rfq_quote_id;
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_rfqqi_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.rfq_quote_items
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_rfq_quote_item_company_refs();

-- ح) التحقق في sales_quotations و sales_quotation_items
CREATE OR REPLACE FUNCTION public.fn_validate_sq_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.sales_quotations',  NEW.parent_quotation_id,      NEW.company_id, 'parent_quotation_id');
    PERFORM public.fn_assert_same_company('public.customers',         NEW.customer_id,              NEW.company_id, 'customer_id');
    PERFORM public.fn_assert_same_company('public.warehouses',        NEW.warehouse_id,             NEW.company_id, 'warehouse_id');
    PERFORM public.fn_assert_same_company('public.branches',          NEW.branch_id,                NEW.company_id, 'branch_id');
    PERFORM public.fn_assert_same_company('public.cost_centers',      NEW.cost_center_id,           NEW.company_id, 'cost_center_id');
    PERFORM public.fn_assert_same_company('public.projects',          NEW.project_id,               NEW.company_id, 'project_id');
    PERFORM public.fn_assert_same_company('public.employees',         NEW.salesperson_employee_id,  NEW.company_id, 'salesperson_employee_id');
    PERFORM public.fn_assert_same_company('public.approval_requests', NEW.approval_request_id,      NEW.company_id, 'approval_request_id');
    PERFORM public.fn_assert_same_company('public.sales_orders',      NEW.converted_sales_order_id, NEW.company_id, 'converted_sales_order_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sq_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.sales_quotations
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_sq_company_refs();

CREATE OR REPLACE FUNCTION public.fn_validate_sqi_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.sales_quotations', NEW.quotation_id,   NEW.company_id, 'quotation_id');
    PERFORM public.fn_assert_same_company('public.products',         NEW.product_id,     NEW.company_id, 'product_id');
    PERFORM public.fn_assert_same_company('public.units',            NEW.unit_id,        NEW.company_id, 'unit_id');
    PERFORM public.fn_assert_same_company('public.cost_centers',     NEW.cost_center_id, NEW.company_id, 'cost_center_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sqi_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.sales_quotation_items
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_sqi_company_refs();

-- ط) التحقق في روابط purchase_orders و sales_orders
CREATE OR REPLACE FUNCTION public.fn_validate_po_doc_cycle_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.purchase_requests', NEW.purchase_request_id, NEW.company_id, 'purchase_request_id');
    PERFORM public.fn_assert_same_company('public.rfqs',              NEW.rfq_id,              NEW.company_id, 'rfq_id');
    PERFORM public.fn_assert_same_company('public.rfq_quotes',        NEW.rfq_quote_id,        NEW.company_id, 'rfq_quote_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_po_validate_doc_cycle_refs
    BEFORE INSERT OR UPDATE OF purchase_request_id, rfq_id, rfq_quote_id ON public.purchase_orders
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_po_doc_cycle_refs();

CREATE OR REPLACE FUNCTION public.fn_validate_so_doc_cycle_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    PERFORM public.fn_assert_same_company('public.sales_quotations', NEW.quotation_id, NEW.company_id, 'quotation_id');
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_so_validate_doc_cycle_refs
    BEFORE INSERT OR UPDATE OF quotation_id ON public.sales_orders
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_so_doc_cycle_refs();

-- =====================================================================
-- 6) دوال التحويل التلقائي (Quote -> Purchase Order / Sales Order)
-- =====================================================================

-- أ) تحويل عرض مورد فائز في RFQ إلى أمر شراء (Draft PO)
-- ملاحظة: المستدعي (Backend) مسؤول عن توليد p_po_number من company_sequences و settings
CREATE OR REPLACE FUNCTION public.fn_convert_rfq_quote_to_po(
    p_rfq_quote_id uuid,
    p_po_number character varying,
    p_actor_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_quote          RECORD;
    v_rfq            RECORD;
    v_sup            RECORD;
    v_po_id          uuid;
    v_item           RECORD;
    v_item_count     integer;
    v_missing        integer;
    v_discount_rate  numeric(5,2);
    v_net_unit_price numeric(14,2);
    v_due_date       date;
BEGIN
    IF p_po_number IS NULL OR btrim(p_po_number) = '' THEN
        RAISE EXCEPTION 'p_po_number is required';
    END IF;

    SELECT * INTO v_quote FROM public.rfq_quotes WHERE id = p_rfq_quote_id FOR UPDATE;
    IF v_quote IS NULL THEN
        RAISE EXCEPTION 'RFQ quote % not found', p_rfq_quote_id;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.purchase_orders
         WHERE company_id = v_quote.company_id AND order_number = p_po_number
    ) THEN
        RAISE EXCEPTION 'Purchase order number "%" already exists for company %', p_po_number, v_quote.company_id;
    END IF;

    SELECT * INTO v_rfq FROM public.rfqs WHERE id = v_quote.rfq_id FOR UPDATE;
    IF v_rfq.status IN ('awarded', 'closed', 'cancelled') OR v_rfq.awarded_quote_id IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot award RFQ % in status %', v_rfq.rfq_number, v_rfq.status;
    END IF;

    IF v_quote.status NOT IN ('received', 'shortlisted') THEN
        RAISE EXCEPTION 'RFQ quote % must be in received or shortlisted status (current=%)', v_quote.id, v_quote.status;
    END IF;

    -- التحقق من وجود بنود في عرض المورد
    SELECT COUNT(*) INTO v_item_count
      FROM public.rfq_quote_items
     WHERE rfq_quote_id = v_quote.id;

    IF v_item_count = 0 THEN
        RAISE EXCEPTION 'RFQ quote % has no items to convert to Purchase Order', v_quote.id;
    END IF;

    -- التأكد من ربط كل بنود العرض بمنتجات في النظام قبل إنشاء PO
    SELECT COUNT(*) INTO v_missing
      FROM public.rfq_quote_items rqi
      JOIN public.rfq_items ri ON ri.id = rqi.rfq_item_id
     WHERE rqi.rfq_quote_id = v_quote.id
       AND COALESCE(rqi.product_id, ri.product_id) IS NULL;

    IF v_missing > 0 THEN
        RAISE EXCEPTION '% quote item(s) must be linked to a product_id before converting to Purchase Order', v_missing;
    END IF;

    SELECT id, connected_company_id INTO v_sup
      FROM public.suppliers
     WHERE id = v_quote.supplier_id AND company_id = v_quote.company_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Supplier % not found for company %', v_quote.supplier_id, v_quote.company_id;
    END IF;

    v_discount_rate := CASE
        WHEN COALESCE(v_quote.discount_rate, 0) > 0 THEN v_quote.discount_rate
        WHEN v_quote.subtotal > 0 AND COALESCE(v_quote.discount_amount, 0) > 0
             THEN LEAST(100, ROUND((v_quote.discount_amount / v_quote.subtotal) * 100.0, 2))
        ELSE 0
    END;

    v_due_date := (CURRENT_DATE + GREATEST(0, COALESCE(v_quote.payment_terms_days, 0)));

    INSERT INTO public.purchase_orders (
        company_id, order_number, supplier_id, supplier_company_id, order_date, due_date,
        currency_id, exchange_rate, subtotal, discount_rate, discount_amount, tax_total, total,
        payment_type, payment_terms_days, status, created_by,
        default_cost_center_id, project_id, purchase_request_id, rfq_id, rfq_quote_id
    ) VALUES (
        v_quote.company_id, p_po_number, v_quote.supplier_id, v_sup.connected_company_id, CURRENT_DATE, v_due_date,
        v_quote.currency_id, v_quote.exchange_rate, v_quote.subtotal, v_discount_rate, v_quote.discount_amount, v_quote.tax_total, v_quote.total,
        'credit', v_quote.payment_terms_days, 'draft', p_actor_id,
        v_rfq.cost_center_id, v_rfq.project_id, v_rfq.purchase_request_id, v_rfq.id, v_quote.id
    )
    RETURNING id INTO v_po_id;

    -- ملاحظة: يُسمح عمداً بأن تكون كمية عرض المورد أقل من rfq_items.quantity لدعم التوريد الجزئي
    FOR v_item IN
        SELECT rqi.*, ri.unit_id, ri.conversion_factor, ri.pr_item_id,
               COALESCE(rqi.product_id, ri.product_id) AS eff_product_id
          FROM public.rfq_quote_items rqi
          JOIN public.rfq_items ri ON ri.id = rqi.rfq_item_id
         WHERE rqi.rfq_quote_id = v_quote.id
         ORDER BY ri.sort_order
    LOOP
        v_net_unit_price := CASE
            WHEN COALESCE(v_item.discount_amount, 0) > 0 AND v_item.quantity > 0
                 THEN GREATEST(0, ROUND(((v_item.unit_price * v_item.quantity) - v_item.discount_amount) / v_item.quantity, 2))
            ELSE ROUND(v_item.unit_price * (1 - (v_item.discount_rate / 100.0)), 2)
        END;

        INSERT INTO public.purchase_order_items (
            order_id, product_id, quantity, base_quantity, unit_id, conversion_factor,
            unit_price, discount_rate, discount_amount, net_unit_price,
            tax_rate, tax_amount, line_total, cost_center_id
        ) VALUES (
            v_po_id, v_item.eff_product_id, v_item.quantity,
            ROUND(v_item.quantity * v_item.conversion_factor, 3),
            v_item.unit_id, v_item.conversion_factor,
            v_item.unit_price, v_item.discount_rate, v_item.discount_amount,
            v_net_unit_price,
            v_item.tax_rate, v_item.tax_amount, v_item.line_total, v_rfq.cost_center_id
        );

        IF v_item.pr_item_id IS NOT NULL THEN
            UPDATE public.purchase_request_items pri
               SET ordered_quantity = ordered_quantity + ROUND(
                       (v_item.quantity * v_item.conversion_factor) / NULLIF(pri.conversion_factor, 0),
                       3
                   )
             WHERE pri.id = v_item.pr_item_id
               AND pri.company_id = v_quote.company_id;
        END IF;
    END LOOP;

    -- ترسية العرض وتحديث حالات RFQ و PR
    UPDATE public.rfq_quotes
       SET is_winner = (id = v_quote.id),
           status    = CASE WHEN id = v_quote.id THEN 'awarded' ELSE 'rejected' END
     WHERE rfq_id = v_rfq.id
       AND status NOT IN ('declined');

    UPDATE public.rfqs
       SET status = 'awarded', awarded_quote_id = v_quote.id, closed_at = now()
     WHERE id = v_rfq.id;

    IF v_rfq.purchase_request_id IS NOT NULL THEN
        UPDATE public.purchase_requests pr
           SET status = CASE
               WHEN NOT EXISTS (
                   SELECT 1 FROM public.purchase_request_items pri
                    WHERE pri.purchase_request_id = pr.id
                      AND pri.ordered_quantity < pri.requested_quantity
               ) THEN 'ordered'
               WHEN EXISTS (
                   SELECT 1 FROM public.purchase_request_items pri
                    WHERE pri.purchase_request_id = pr.id
                      AND pri.ordered_quantity > 0
               ) THEN 'partially_ordered'
               ELSE pr.status
           END
         WHERE pr.id = v_rfq.purchase_request_id;
    END IF;

    RETURN v_po_id;
END;
$$;

-- ب) تحويل عرض سعر عميل إلى أمر بيع (Draft Sales Order)
-- ملاحظة:
--   1. المستدعي (Backend) مسؤول عن توليد p_so_number من company_sequences و settings
--   2. يُسمح بتحويل المسودة (draft) فقط عند عدم وجود مسار موافقات فعّال لـ 'sales_quote'
CREATE OR REPLACE FUNCTION public.fn_convert_quotation_to_sales_order(
    p_quotation_id uuid,
    p_so_number character varying,
    p_actor_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_qt                RECORD;
    v_so_id             uuid;
    v_eff_discount_rate numeric(5,2);
BEGIN
    IF p_so_number IS NULL OR btrim(p_so_number) = '' THEN
        RAISE EXCEPTION 'p_so_number is required';
    END IF;

    SELECT * INTO v_qt FROM public.sales_quotations WHERE id = p_quotation_id FOR UPDATE;
    IF v_qt IS NULL THEN
        RAISE EXCEPTION 'Sales quotation % not found', p_quotation_id;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.sales_orders
         WHERE company_id = v_qt.company_id AND order_number = p_so_number
    ) THEN
        RAISE EXCEPTION 'Sales order number "%" already exists for company %', p_so_number, v_qt.company_id;
    END IF;

    IF v_qt.status NOT IN ('draft', 'approved', 'sent', 'accepted')
       OR v_qt.converted_sales_order_id IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot convert quotation % from status %', v_qt.quotation_number, v_qt.status;
    END IF;

    IF v_qt.status = 'draft' AND EXISTS (
        SELECT 1 FROM public.approval_workflows
         WHERE company_id = v_qt.company_id
           AND document_type = 'sales_quote'
           AND is_active = true
    ) THEN
        RAISE EXCEPTION 'Quotation % requires approval before conversion (active workflow exists for sales_quote)', v_qt.quotation_number;
    END IF;

    IF v_qt.valid_until < CURRENT_DATE THEN
        RAISE EXCEPTION 'Quotation % expired on % and cannot be converted', v_qt.quotation_number, v_qt.valid_until;
    END IF;

    IF v_qt.customer_id IS NULL THEN
        RAISE EXCEPTION 'Quotation % must be linked to a customer_id before converting to Sales Order', v_qt.quotation_number;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.sales_quotation_items WHERE quotation_id = v_qt.id) THEN
        RAISE EXCEPTION 'Quotation % has no items to convert to Sales Order', v_qt.quotation_number;
    END IF;

    v_eff_discount_rate := CASE
        WHEN COALESCE(v_qt.discount_rate, 0) > 0 THEN v_qt.discount_rate
        WHEN v_qt.subtotal > 0 AND COALESCE(v_qt.discount_amount, 0) > 0
             THEN LEAST(100, ROUND((v_qt.discount_amount / v_qt.subtotal) * 100.0, 2))
        ELSE 0
    END;

    INSERT INTO public.sales_orders (
        company_id, order_number, customer_id, order_date,
        currency_id, exchange_rate, subtotal, discount_rate, tax_total, total,
        payment_type, payment_terms_days, status, created_by,
        warehouse_id, default_cost_center_id, project_id, quotation_id
    ) VALUES (
        v_qt.company_id, p_so_number, v_qt.customer_id, CURRENT_DATE,
        v_qt.currency_id, v_qt.exchange_rate, v_qt.subtotal, v_eff_discount_rate, v_qt.tax_total, v_qt.total,
        CASE WHEN v_qt.payment_terms_days > 0 THEN 'credit' ELSE 'cash' END,
        v_qt.payment_terms_days, 'draft', p_actor_id,
        v_qt.warehouse_id, v_qt.cost_center_id, v_qt.project_id, v_qt.id
    )
    RETURNING id INTO v_so_id;

    INSERT INTO public.sales_order_items (
        order_id, product_id, quantity, bonus_quantity, unit_id, conversion_factor,
        unit_price, discount_rate, discount_amount, net_unit_price,
        tax_rate, tax_amount, line_total, cost_center_id
    )
    SELECT v_so_id, sqi.product_id, sqi.quantity, sqi.bonus_quantity, sqi.unit_id, sqi.conversion_factor,
           sqi.unit_price, sqi.discount_rate, sqi.discount_amount, sqi.net_unit_price,
           sqi.tax_rate, sqi.tax_amount, sqi.line_total, COALESCE(sqi.cost_center_id, v_qt.cost_center_id)
      FROM public.sales_quotation_items sqi
     WHERE sqi.quotation_id = v_qt.id
     ORDER BY sqi.sort_order;

    UPDATE public.sales_quotations
       SET status = 'converted',
           converted_sales_order_id = v_so_id,
           accepted_at = COALESCE(accepted_at, now())
     WHERE id = v_qt.id;

    RETURN v_so_id;
END;
$$;

-- =====================================================================
-- 7) إضافة بادئات الترقيم في إعدادات الشركات الجديدة والحالية
-- =====================================================================
CREATE OR REPLACE FUNCTION public.fn_seed_doc_cycle_prefixes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
SET row_security TO 'on'
AS $$
BEGIN
    INSERT INTO public.settings (company_id, key, value) VALUES
        (NEW.id, 'numbering_purchase_request_prefix', to_jsonb('PR-'::text)),
        (NEW.id, 'numbering_rfq_prefix',              to_jsonb('RFQ-'::text)),
        (NEW.id, 'numbering_sales_quotation_prefix',  to_jsonb('QT-'::text))
    ON CONFLICT (company_id, key) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_company_seed_doc_cycle_prefixes
    AFTER INSERT ON public.companies
    FOR EACH ROW EXECUTE FUNCTION public.fn_seed_doc_cycle_prefixes();

INSERT INTO public.settings (company_id, key, value)
SELECT c.id, v.k, v.val
  FROM public.companies c
 CROSS JOIN (VALUES
    ('numbering_purchase_request_prefix', to_jsonb('PR-'::text)),
    ('numbering_rfq_prefix',              to_jsonb('RFQ-'::text)),
    ('numbering_sales_quotation_prefix',  to_jsonb('QT-'::text))
 ) AS v(k, val)
ON CONFLICT (company_id, key) DO NOTHING;
