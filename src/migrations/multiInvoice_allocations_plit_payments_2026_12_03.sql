-- =====================================================================
--  multiInvoice_allocations_split_payments_FIXED_v2.sql
--  الإصدار المصحح (v2) — 2026-12-03
--
--  الإصلاحات المنفذة:
--    [P0-1] معالجة credit_balance بقيد محاسبي صحيح (مدين: الدفعات المقدمة، دائن: الذمة)
--    [P0-2] قفل صف الوردية (SELECT FOR UPDATE) قبل تحديث الإحصائيات
--    [P0-3] تصحيح الترحيل التاريخي للعملات المتعددة (حساب exchange_rate)
--    [P1-1] إنشاء سجل cheques عند method='cheque' مع جميع الحقول المطلوبة
--    [P1-2] إضافة دالة fn_cancel_payment_group (عكس كامل للمجموعة)
--    [P1-3] إضافة triggers التحقق من تطابق company_id للجداول الفرعية
--    [P1-4] إضافة audit triggers على payment_group_lines/targets/payment_allocations
--    [P2-1] إضافة فهارس مفقودة على payment_group_id
--    [P2-2] تصحيح pgl_target_check (إضافة cheque_number و cheque_due_date)
--    [P2-3] تحسين v_unallocated_payments بإضافة exchange_rate
--    [P2-4] إضافة company_id validation trigger على payment_allocations
--
--  المتطلبات:
--    - قاعدة البيانات الأساسية databaseOnixEdresSchema
--    - امتداد uuid-ossp أو pgcrypto (gen_random_uuid)
--    - الدوال المساعدة: fn_ensure_account, audit_trigger, set_updated_at
-- =====================================================================

-- =====================================================================
-- 1) توسيع طرق الدفع المسموحة
-- =====================================================================
ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE public.payments
    ADD CONSTRAINT payments_method_check CHECK (
        method IS NULL OR (method)::text = ANY (ARRAY['cash', 'bank', 'cheque', 'card', 'wallet', 'credit_balance'])
    );

-- =====================================================================
-- 2) جدول مجموعات الدفع المختلط (Payment Groups)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.payment_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    group_number character varying(50) NOT NULL,
    group_date date DEFAULT CURRENT_DATE NOT NULL,
    direction character varying(10) NOT NULL,
    party_type character varying(20) NOT NULL,
    customer_id uuid REFERENCES public.customers(id) ON DELETE RESTRICT,
    supplier_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT,
    currency_id uuid NOT NULL REFERENCES public.currencies(id),
    exchange_rate numeric(18,6) DEFAULT 1 NOT NULL,
    total_amount numeric(14,2) NOT NULL,
    invoice_id uuid REFERENCES public.invoices(id) ON DELETE SET NULL,
    journal_entry_id uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
    reversal_journal_entry_id uuid REFERENCES public.journal_entries(id) ON DELETE SET NULL,
    status character varying(20) DEFAULT 'draft'::character varying NOT NULL,
    notes text,
    idempotency_key character varying(100),
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    confirmed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    confirmed_at timestamp with time zone,
    cancelled_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    cancelled_at timestamp with time zone,
    cancel_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT pg_company_number_unique UNIQUE (company_id, group_number),
    CONSTRAINT pg_direction_check CHECK ((direction)::text = ANY (ARRAY['in', 'out'])),
    CONSTRAINT pg_party_check CHECK (
        ((party_type)::text = 'customer' AND customer_id IS NOT NULL AND supplier_id IS NULL)
        OR ((party_type)::text = 'supplier' AND supplier_id IS NOT NULL AND customer_id IS NULL)
    ),
    CONSTRAINT pg_status_check CHECK ((status)::text = ANY (ARRAY['draft', 'confirmed', 'cancelled'])),
    CONSTRAINT pg_amounts_check CHECK (total_amount > 0 AND exchange_rate > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pg_idempotency
    ON public.payment_groups (company_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- =====================================================================
-- 3) بنود مجموعة الدفع (Payment Group Lines)
--    [إصلاح] إضافة حقول الشيكات: cheque_number, cheque_due_date, drawer_bank_name, cheque_id
--    [إصلاح] تحديث pgl_target_check ليشمل الشيكات
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.payment_group_lines (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    payment_group_id uuid NOT NULL REFERENCES public.payment_groups(id) ON DELETE CASCADE,
    method character varying(20) NOT NULL,
    amount numeric(14,2) NOT NULL,
    cash_register_id uuid REFERENCES public.cash_registers(id) ON DELETE RESTRICT,
    cash_register_shift_id uuid REFERENCES public.cash_register_shifts(id) ON DELETE RESTRICT,
    bank_account_id uuid REFERENCES public.bank_accounts(id) ON DELETE RESTRICT,
    source_payment_id uuid REFERENCES public.payments(id) ON DELETE RESTRICT,
    -- حقول الشيكات
    cheque_number character varying(50),
    cheque_issue_date date,
    cheque_due_date date,
    drawer_bank_name character varying(150),
    drawer_name character varying(200),
    beneficiary_name character varying(200),
    cheque_id uuid REFERENCES public.cheques(id) ON DELETE SET NULL,
    -- حقول عامة
    reference character varying(100),
    notes text,
    generated_payment_id uuid REFERENCES public.payments(id) ON DELETE SET NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT pgl_method_check CHECK ((method)::text = ANY (ARRAY['cash', 'bank', 'cheque', 'card', 'wallet', 'credit_balance'])),
    CONSTRAINT pgl_amount_pos CHECK (amount > 0),

    -- [إصلاح] قيد محسّن يغطي الشيكات
    CONSTRAINT pgl_target_check CHECK (
        (method = 'cash'
         AND cash_register_id IS NOT NULL
         AND bank_account_id IS NULL
         AND source_payment_id IS NULL
         AND cheque_number IS NULL)
        OR (method IN ('bank', 'card', 'wallet')
         AND bank_account_id IS NOT NULL
         AND cash_register_id IS NULL
         AND source_payment_id IS NULL
         AND cheque_number IS NULL)
        OR (method = 'cheque'
         AND cash_register_id IS NULL
         AND source_payment_id IS NULL
         AND cheque_number IS NOT NULL
         AND cheque_due_date IS NOT NULL
         AND cheque_issue_date IS NOT NULL)
        OR (method = 'credit_balance'
         AND source_payment_id IS NOT NULL
         AND cash_register_id IS NULL
         AND bank_account_id IS NULL
         AND cheque_number IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_pgl_group ON public.payment_group_lines (payment_group_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_pgl_company ON public.payment_group_lines (company_id);
CREATE INDEX IF NOT EXISTS idx_pgl_source_payment ON public.payment_group_lines (source_payment_id) WHERE source_payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pgl_cheque ON public.payment_group_lines (cheque_id) WHERE cheque_id IS NOT NULL;

-- =====================================================================
-- 4) الفواتير المستهدفة (Payment Group Targets)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.payment_group_targets (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    payment_group_id uuid NOT NULL REFERENCES public.payment_groups(id) ON DELETE CASCADE,
    invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
    allocated_amount numeric(14,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT pgt_unique_inv UNIQUE (payment_group_id, invoice_id),
    CONSTRAINT pgt_amount_pos CHECK (allocated_amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_pgt_group ON public.payment_group_targets (payment_group_id);
CREATE INDEX IF NOT EXISTS idx_pgt_company ON public.payment_group_targets (company_id);
CREATE INDEX IF NOT EXISTS idx_pgt_invoice ON public.payment_group_targets (invoice_id);

-- =====================================================================
-- 5) إضافة أعمدة على payments
-- =====================================================================
ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS allocated_amount numeric(14,2) DEFAULT 0 NOT NULL,
    ADD COLUMN IF NOT EXISTS payment_group_id uuid REFERENCES public.payment_groups(id) ON DELETE SET NULL;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_allocated_le_amount;
ALTER TABLE public.payments
    ADD CONSTRAINT payments_allocated_le_amount CHECK (allocated_amount >= 0 AND allocated_amount <= (amount + 0.01));

-- =====================================================================
-- 6) جدول توزيع المدفوعات على الفواتير (Payment Allocations)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.payment_allocations (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    payment_id uuid NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
    invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
    allocation_date date DEFAULT CURRENT_DATE NOT NULL,
    allocated_amount numeric(14,2) NOT NULL,
    invoice_amount numeric(14,2) NOT NULL,
    allocation_exchange_rate numeric(18,6) DEFAULT 1 NOT NULL,
    status character varying(20) DEFAULT 'active'::character varying NOT NULL,
    notes text,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reversed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reversed_at timestamp with time zone,
    reversal_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,

    CONSTRAINT pa_amounts_pos CHECK (allocated_amount > 0 AND invoice_amount > 0 AND allocation_exchange_rate > 0),
    CONSTRAINT pa_status_check CHECK ((status)::text = ANY (ARRAY['active', 'reversed']))
);

CREATE INDEX IF NOT EXISTS idx_pa_company_payment ON public.payment_allocations (company_id, payment_id, status);
CREATE INDEX IF NOT EXISTS idx_pa_company_invoice ON public.payment_allocations (company_id, invoice_id, status);

-- =====================================================================
-- 7) Triggers: updated_at + audit + التحقق من company_id
-- =====================================================================

-- ============================================================
-- TRIGGERS: payment groups and allocations
-- PostgreSQL compatible version
-- ============================================================

-- payment_groups
DROP TRIGGER IF EXISTS trg_pg_updated_at ON public.payment_groups;

CREATE TRIGGER trg_pg_updated_at
    BEFORE UPDATE ON public.payment_groups
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_pg_audit ON public.payment_groups;

CREATE TRIGGER trg_pg_audit
    AFTER INSERT OR UPDATE OR DELETE ON public.payment_groups
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_trigger();


-- payment_group_lines
DROP TRIGGER IF EXISTS trg_pgl_updated_at ON public.payment_group_lines;

CREATE TRIGGER trg_pgl_updated_at
    BEFORE UPDATE ON public.payment_group_lines
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_pgl_audit ON public.payment_group_lines;

CREATE TRIGGER trg_pgl_audit
    AFTER INSERT OR UPDATE OR DELETE ON public.payment_group_lines
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_trigger();


-- payment_group_targets
DROP TRIGGER IF EXISTS trg_pgt_audit ON public.payment_group_targets;

CREATE TRIGGER trg_pgt_audit
    AFTER INSERT OR UPDATE OR DELETE ON public.payment_group_targets
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_trigger();


-- payment_allocations
DROP TRIGGER IF EXISTS trg_pa_updated_at ON public.payment_allocations;

CREATE TRIGGER trg_pa_updated_at
    BEFORE UPDATE ON public.payment_allocations
    FOR EACH ROW
    EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_pa_audit ON public.payment_allocations;

CREATE TRIGGER trg_pa_audit
    AFTER INSERT OR UPDATE OR DELETE ON public.payment_allocations
    FOR EACH ROW
    EXECUTE FUNCTION public.audit_trigger();


-- =====================================================================
-- 8) دوال التحقق من تطابق company_id للجداول الفرعية
-- =====================================================================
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

-- التحقق في payment_group_lines
CREATE OR REPLACE FUNCTION public.fn_validate_pgl_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_group_company_id uuid;
BEGIN
    SELECT company_id INTO v_group_company_id
      FROM public.payment_groups WHERE id = NEW.payment_group_id;

    IF v_group_company_id IS NULL THEN
        RAISE EXCEPTION 'payment_group_id % not found', NEW.payment_group_id;
    END IF;

    IF NEW.company_id <> v_group_company_id THEN
        RAISE EXCEPTION 'payment_group_lines.company_id (%) does not match payment_groups.company_id (%)',
            NEW.company_id, v_group_company_id;
    END IF;

    PERFORM public.fn_assert_same_company('public.cash_registers', NEW.cash_register_id, NEW.company_id, 'cash_register_id');
    PERFORM public.fn_assert_same_company('public.bank_accounts',  NEW.bank_account_id,  NEW.company_id, 'bank_account_id');

    IF NEW.source_payment_id IS NOT NULL THEN
        PERFORM public.fn_assert_same_company('public.payments', NEW.source_payment_id, NEW.company_id, 'source_payment_id');
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pgl_validate_company_refs ON public.payment_group_lines;
CREATE TRIGGER trg_pgl_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.payment_group_lines
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_pgl_company_refs();

-- التحقق في payment_group_targets
CREATE OR REPLACE FUNCTION public.fn_validate_pgt_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_group_company_id uuid;
    v_inv_company_id uuid;
BEGIN
    SELECT company_id INTO v_group_company_id
      FROM public.payment_groups WHERE id = NEW.payment_group_id;

    IF v_group_company_id IS NULL THEN
        RAISE EXCEPTION 'payment_group_id % not found', NEW.payment_group_id;
    END IF;

    IF NEW.company_id <> v_group_company_id THEN
        RAISE EXCEPTION 'payment_group_targets.company_id (%) does not match payment_groups.company_id (%)',
            NEW.company_id, v_group_company_id;
    END IF;

    SELECT company_id INTO v_inv_company_id FROM public.invoices WHERE id = NEW.invoice_id;
    IF v_inv_company_id IS NULL THEN
        RAISE EXCEPTION 'invoice_id % not found', NEW.invoice_id;
    END IF;
    IF v_inv_company_id <> NEW.company_id THEN
        RAISE EXCEPTION 'invoice_id % does not belong to company %', NEW.invoice_id, NEW.company_id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pgt_validate_company_refs ON public.payment_group_targets;
CREATE TRIGGER trg_pgt_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.payment_group_targets
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_pgt_company_refs();

-- التحقق في payment_allocations
CREATE OR REPLACE FUNCTION public.fn_validate_pa_company_refs() RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_pay_company_id uuid;
    v_inv_company_id uuid;
BEGIN
    SELECT company_id INTO v_pay_company_id FROM public.payments WHERE id = NEW.payment_id;
    IF v_pay_company_id IS NULL THEN
        RAISE EXCEPTION 'payment_id % not found', NEW.payment_id;
    END IF;
    IF v_pay_company_id <> NEW.company_id THEN
        RAISE EXCEPTION 'payment_id % does not belong to company %', NEW.payment_id, NEW.company_id;
    END IF;

    SELECT company_id INTO v_inv_company_id FROM public.invoices WHERE id = NEW.invoice_id;
    IF v_inv_company_id IS NULL THEN
        RAISE EXCEPTION 'invoice_id % not found', NEW.invoice_id;
    END IF;
    IF v_inv_company_id <> NEW.company_id THEN
        RAISE EXCEPTION 'invoice_id % does not belong to company %', NEW.invoice_id, NEW.company_id;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_pa_validate_company_refs ON public.payment_allocations;
CREATE TRIGGER trg_pa_validate_company_refs
    BEFORE INSERT OR UPDATE ON public.payment_allocations
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_pa_company_refs();

-- =====================================================================
-- 9) الترحيل التاريخي الآمن
--    [إصلاح P0-3] حساب exchange_rate و invoice_amount بشكل صحيح للعملات المتعددة
-- =====================================================================
INSERT INTO public.payment_allocations (
    company_id, payment_id, invoice_id, allocation_date,
    allocated_amount, invoice_amount, allocation_exchange_rate, status, created_by
)
SELECT p.company_id, p.id, p.invoice_id, p.payment_date,
       p.amount,
       ROUND(p.amount * COALESCE(p.exchange_rate, 1) / NULLIF(COALESCE(i.exchange_rate, 1), 0), 2),
       COALESCE(p.exchange_rate, 1) / NULLIF(COALESCE(i.exchange_rate, 1), 0),
       'active', p.created_by
  FROM public.payments p
  JOIN public.invoices i ON i.id = p.invoice_id
 WHERE p.invoice_id IS NOT NULL
   AND p.status = 'confirmed'
   AND NOT EXISTS (
       SELECT 1 FROM public.payment_allocations pa
        WHERE pa.payment_id = p.id AND pa.invoice_id = p.invoice_id AND pa.status = 'active'
   )
ON CONFLICT DO NOTHING;

UPDATE public.payments p
   SET allocated_amount = COALESCE((
       SELECT SUM(pa.allocated_amount)
         FROM public.payment_allocations pa
        WHERE pa.payment_id = p.id AND pa.status = 'active'
   ), 0)
 WHERE p.status = 'confirmed';

-- =====================================================================
-- 10) دالة توزيع مبلغ من سند على فاتورة
-- =====================================================================
CREATE OR REPLACE FUNCTION public.fn_allocate_payment(
    p_payment_id uuid,
    p_invoice_id uuid,
    p_amount numeric,
    p_actor_id uuid DEFAULT NULL,
    p_notes text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_pay             RECORD;
    v_inv             RECORD;
    v_alloc_id        uuid;
    v_unallocated     numeric(14,2);
    v_inv_remaining   numeric(14,2);
    v_inv_amount      numeric(14,2);
    v_rate            numeric(18,6) := 1;
    v_new_paid        numeric(14,2);
BEGIN
    IF COALESCE(p_amount, 0) <= 0 THEN
        RAISE EXCEPTION 'Allocation amount must be > 0';
    END IF;

    SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
    IF v_pay IS NULL THEN
        RAISE EXCEPTION 'Payment % not found', p_payment_id;
    END IF;
    IF v_pay.status <> 'confirmed' THEN
        RAISE EXCEPTION 'Only confirmed payments can be allocated (current=%)', v_pay.status;
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
    IF v_inv IS NULL THEN
        RAISE EXCEPTION 'Invoice % not found', p_invoice_id;
    END IF;
    IF v_inv.company_id <> v_pay.company_id THEN
        RAISE EXCEPTION 'Company mismatch between payment and invoice';
    END IF;
    IF v_inv.status IN ('cancelled', 'paid') THEN
        RAISE EXCEPTION 'Cannot allocate to invoice % in status %', v_inv.invoice_number, v_inv.status;
    END IF;

    -- التحقق من تطابق الطرف
    IF v_pay.payment_type IN ('receive', 'credit_apply') AND v_inv.invoice_type IN ('sale', 'sales') THEN
        IF v_pay.customer_id IS NOT NULL AND v_inv.customer_id IS DISTINCT FROM v_pay.customer_id THEN
            RAISE EXCEPTION 'Customer mismatch between payment and invoice %', v_inv.invoice_number;
        END IF;
    ELSIF v_pay.payment_type IN ('pay', 'credit_apply') AND v_inv.invoice_type IN ('purchase', 'purchases') THEN
        IF v_pay.supplier_id IS NOT NULL AND v_inv.supplier_id IS DISTINCT FROM v_pay.supplier_id THEN
            RAISE EXCEPTION 'Supplier mismatch between payment and invoice %', v_inv.invoice_number;
        END IF;
    ELSE
        RAISE EXCEPTION 'Payment type (%) is incompatible with invoice type (%)', v_pay.payment_type, v_inv.invoice_type;
    END IF;

    v_unallocated := ROUND(v_pay.amount - v_pay.allocated_amount, 2);
    IF p_amount > v_unallocated + 0.01 THEN
        RAISE EXCEPTION 'Allocation (%) exceeds unallocated payment balance (%)', p_amount, v_unallocated;
    END IF;

    -- حساب القيمة بعملة الفاتورة إن اختلفت العملتان
    IF v_pay.currency_id <> v_inv.currency_id THEN
        v_rate := COALESCE(v_pay.exchange_rate, 1) / NULLIF(COALESCE(v_inv.exchange_rate, 1), 0);
    END IF;
    v_inv_amount := ROUND(p_amount * v_rate, 2);

    v_inv_remaining := ROUND(v_inv.total - COALESCE(v_inv.paid_amount, 0), 2);
    IF v_inv_amount > v_inv_remaining + 0.01 THEN
        RAISE EXCEPTION 'Allocated invoice amount (%) exceeds remaining due (%) on invoice %',
            v_inv_amount, v_inv_remaining, v_inv.invoice_number;
    END IF;

    INSERT INTO public.payment_allocations (
        company_id, payment_id, invoice_id, allocation_date,
        allocated_amount, invoice_amount, allocation_exchange_rate,
        status, notes, created_by
    ) VALUES (
        v_pay.company_id, v_pay.id, v_inv.id, CURRENT_DATE,
        ROUND(p_amount, 2), v_inv_amount, v_rate,
        'active', p_notes, p_actor_id
    )
    RETURNING id INTO v_alloc_id;

    UPDATE public.payments
       SET allocated_amount = ROUND(allocated_amount + p_amount, 2),
           updated_at = now()
     WHERE id = v_pay.id;

    v_new_paid := LEAST(v_inv.total, ROUND(COALESCE(v_inv.paid_amount, 0) + v_inv_amount, 2));
    UPDATE public.invoices
       SET paid_amount = v_new_paid,
           status      = CASE WHEN v_new_paid >= v_inv.total - 0.01 THEN 'paid' ELSE 'partial' END
     WHERE id = v_inv.id;

    RETURN v_alloc_id;
END;
$$;

-- =====================================================================
-- 11) توزيع تلقائي FIFO
-- =====================================================================
CREATE OR REPLACE FUNCTION public.fn_auto_allocate_payment_fifo(
    p_payment_id uuid,
    p_actor_id uuid DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_pay        RECORD;
    v_inv        RECORD;
    v_remaining  numeric(14,2);
    v_inv_due    numeric(14,2);
    v_apply      numeric(14,2);
    v_count      integer := 0;
BEGIN
    SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
    IF v_pay IS NULL THEN
        RAISE EXCEPTION 'Payment % not found', p_payment_id;
    END IF;

    v_remaining := ROUND(v_pay.amount - v_pay.allocated_amount, 2);
    IF v_remaining <= 0 THEN
        RETURN 0;
    END IF;

    FOR v_inv IN
        SELECT i.*
          FROM public.invoices i
         WHERE i.company_id = v_pay.company_id
           AND i.status IN ('unpaid', 'partial')
           AND i.currency_id = v_pay.currency_id
           AND (
               (v_pay.customer_id IS NOT NULL AND i.customer_id = v_pay.customer_id AND i.invoice_type IN ('sale', 'sales'))
               OR
               (v_pay.supplier_id IS NOT NULL AND i.supplier_id = v_pay.supplier_id AND i.invoice_type IN ('purchase', 'purchases'))
           )
         ORDER BY COALESCE(i.due_date, i.invoice_date) ASC, i.invoice_date ASC, i.created_at ASC
         FOR UPDATE
    LOOP
        EXIT WHEN v_remaining <= 0.005;

        v_inv_due := ROUND(v_inv.total - COALESCE(v_inv.paid_amount, 0), 2);
        IF v_inv_due <= 0 THEN CONTINUE; END IF;

        v_apply := LEAST(v_remaining, v_inv_due);
        PERFORM public.fn_allocate_payment(v_pay.id, v_inv.id, v_apply, p_actor_id, 'توزيع تلقائي FIFO');

        v_remaining := ROUND(v_remaining - v_apply, 2);
        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$$;

-- =====================================================================
-- 12) عكس توزيع معين
-- =====================================================================
CREATE OR REPLACE FUNCTION public.fn_reverse_payment_allocation(
    p_allocation_id uuid,
    p_actor_id uuid DEFAULT NULL,
    p_reason text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_alloc    RECORD;
    v_inv      RECORD;
    v_new_paid numeric(14,2);
BEGIN
    SELECT * INTO v_alloc FROM public.payment_allocations WHERE id = p_allocation_id FOR UPDATE;
    IF v_alloc IS NULL THEN
        RAISE EXCEPTION 'Allocation % not found', p_allocation_id;
    END IF;
    IF v_alloc.status <> 'active' THEN
        RAISE EXCEPTION 'Allocation % is already %', p_allocation_id, v_alloc.status;
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = v_alloc.invoice_id FOR UPDATE;

    UPDATE public.payment_allocations
       SET status = 'reversed',
           reversed_by = p_actor_id,
           reversed_at = now(),
           reversal_reason = p_reason
     WHERE id = v_alloc.id;

    UPDATE public.payments
       SET allocated_amount = GREATEST(0, ROUND(allocated_amount - v_alloc.allocated_amount, 2)),
           updated_at = now()
     WHERE id = v_alloc.payment_id;

    v_new_paid := GREATEST(0, ROUND(COALESCE(v_inv.paid_amount, 0) - v_alloc.invoice_amount, 2));
    UPDATE public.invoices
       SET paid_amount = v_new_paid,
           status = CASE
               WHEN v_new_paid <= 0.005 THEN 'unpaid'
               WHEN v_new_paid >= v_inv.total - 0.01 THEN 'paid'
               ELSE 'partial'
           END
     WHERE id = v_inv.id;
END;
$$;

-- =====================================================================
-- 13) [إصلاح P0-1, P0-2, P1-1] دالة اعتماد مجموعة الدفع المختلط
--     الإصلاحات:
--       - قفل الوردية قبل التحديث
--       - إنشاء سجل cheques عند method='cheque'
--       - معالجة credit_balance بقيد محاسبي صحيح
-- =====================================================================
CREATE OR REPLACE FUNCTION public.fn_confirm_payment_group(
    p_group_id uuid,
    p_actor_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_grp             RECORD;
    v_line            RECORD;
    v_tgt             RECORD;
    v_lines_sum       numeric(14,2);
    v_targets_sum     numeric(14,2);
    v_entry_number    integer;
    v_je_id           uuid;
    v_party_acc       uuid;
    v_line_acc        uuid;
    v_pay_id          uuid;
    v_bat_id          uuid;
    v_bat_num         character varying(50);
    v_voucher_num     character varying(50);
    v_base_amt        numeric(14,2);
    v_alloc_pool      numeric(14,2);
    v_take            numeric(14,2);
    v_tgt_rem         numeric(14,2);
    v_seq             integer := 0;
    v_cheque_id       uuid;
    v_cheque_rec_num  character varying(50);
    v_shift           RECORD;
    v_advance_acc     uuid;
    v_je_lines_count  integer := 0;
BEGIN
    SELECT * INTO v_grp FROM public.payment_groups WHERE id = p_group_id FOR UPDATE;
    IF v_grp IS NULL THEN
        RAISE EXCEPTION 'Payment group % not found', p_group_id;
    END IF;
    IF v_grp.status <> 'draft' THEN
        RAISE EXCEPTION 'Payment group % is already %', v_grp.group_number, v_grp.status;
    END IF;

    -- التحقق من تطابق مجموع البنود مع الإجمالي
    SELECT COALESCE(SUM(amount), 0) INTO v_lines_sum
      FROM public.payment_group_lines WHERE payment_group_id = v_grp.id;

    IF ABS(v_lines_sum - v_grp.total_amount) > 0.01 THEN
        RAISE EXCEPTION 'Split payment lines sum (%) does not match group total (%)', v_lines_sum, v_grp.total_amount;
    END IF;

    -- تجهيز الفواتير المستهدفة
    IF v_grp.invoice_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.payment_group_targets WHERE payment_group_id = v_grp.id
    ) THEN
        INSERT INTO public.payment_group_targets (company_id, payment_group_id, invoice_id, allocated_amount)
        VALUES (v_grp.company_id, v_grp.id, v_grp.invoice_id, v_grp.total_amount);
    END IF;

    SELECT COALESCE(SUM(allocated_amount), 0) INTO v_targets_sum
      FROM public.payment_group_targets WHERE payment_group_id = v_grp.id;

    IF v_targets_sum > v_grp.total_amount + 0.01 THEN
        RAISE EXCEPTION 'Target invoices allocation (%) exceeds payment group total (%)', v_targets_sum, v_grp.total_amount;
    END IF;

    -- حساب طرف القيد (حساب العميل أو المورد)
    IF v_grp.party_type = 'customer' THEN
        SELECT COALESCE(account_id, public.fn_ensure_account(v_grp.company_id, '1121', 'ذمم العملاء', 'asset', '11'))
          INTO v_party_acc FROM public.customers WHERE id = v_grp.customer_id;
    ELSE
        SELECT COALESCE(account_id, public.fn_ensure_account(v_grp.company_id, '2111', 'ذمم الموردين ومقاولي الباطن', 'liability', '21'))
          INTO v_party_acc FROM public.suppliers WHERE id = v_grp.supplier_id;
    END IF;

    -- [إصلاح] إنشاء قيد واحد لكل المجموعة (بما فيها credit_balance)
    SELECT COALESCE(MAX(entry_number), 0) + 1 INTO v_entry_number
      FROM public.journal_entries WHERE company_id = v_grp.company_id;

    INSERT INTO public.journal_entries (
        company_id, entry_number, entry_date, description,
        source_type, source_id, status, created_by
    ) VALUES (
        v_grp.company_id, v_entry_number, v_grp.group_date,
        'سداد مختلط (' || v_grp.group_number || ')',
        CASE WHEN v_grp.direction = 'in' THEN 'sales_payment' ELSE 'purchase_payment' END,
        v_grp.id, 'draft', p_actor_id
    )
    RETURNING id INTO v_je_id;

    -- معالجة كل جزء من أجزاء الدفع
    FOR v_line IN
        SELECT * FROM public.payment_group_lines
         WHERE payment_group_id = v_grp.id
         ORDER BY sort_order ASC, id ASC
    LOOP
        v_seq := v_seq + 1;
        v_voucher_num := v_grp.group_number || '-' || v_seq;
        v_base_amt := ROUND(v_line.amount * v_grp.exchange_rate, 2);
        v_pay_id := NULL;

        IF v_line.method = 'credit_balance' THEN
            -- [إصلاح P0-1] معالجة credit_balance بقيد محاسبي صحيح
            -- السند المصدر قيّد مسبقاً: مدين (نقد/بنك) / دائن (دفعات مقدمة)
            -- هنا نعكس: مدين (دفعات مقدمة) / دائن (ذمة الطرف)
            IF v_grp.direction = 'in' THEN
                v_advance_acc := public.fn_ensure_account(v_grp.company_id, '2131', 'دفعات مقدمة من العملاء', 'liability', '21');
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_advance_acc, v_base_amt, 0, 'استخدام دفعة مقدمة - ' || v_voucher_num);
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_party_acc, 0, v_base_amt, 'تخفيض ذمة العميل - ' || v_voucher_num);
            ELSE
                v_advance_acc := public.fn_ensure_account(v_grp.company_id, '1129', 'دفعات مقدمة للموردين', 'asset', '11');
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_party_acc, v_base_amt, 0, 'تخفيض ذمة المورد - ' || v_voucher_num);
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_advance_acc, 0, v_base_amt, 'استخدام دفعة مقدمة - ' || v_voucher_num);
            END IF;
            v_je_lines_count := v_je_lines_count + 2;

            -- رجوع للسند المصدر (لا ننشئ payment فرعي جديد)
            v_pay_id := v_line.source_payment_id;

        ELSIF v_line.method = 'cheque' THEN
            -- [إصلاح P1-1] إنشاء سجل cheques
            v_line_acc := CASE
                WHEN v_grp.direction = 'in'
                    THEN public.fn_ensure_account(v_grp.company_id, '1123', 'أوراق قبض وشيكات تحت التحصيل', 'asset', '11')
                ELSE public.fn_ensure_account(v_grp.company_id, '2113', 'أوراق دفع وشيكات صادرة', 'liability', '21')
            END;

            -- توليد رقم سجل الشيك
            v_cheque_rec_num := 'CHQ-' || v_voucher_num;

            INSERT INTO public.cheques (
                company_id, cheque_record_number, cheque_number, cheque_type,
                bank_account_id, drawer_bank_name, drawer_name, beneficiary_name,
                customer_id, supplier_id, amount, currency_id, exchange_rate,
                issue_date, due_date, received_date, status, journal_entry_id,
                created_by, created_at
            ) VALUES (
                v_grp.company_id, v_cheque_rec_num, v_line.cheque_number,
                CASE WHEN v_grp.direction = 'in' THEN 'incoming' ELSE 'outgoing' END,
                -- للشيكات الصادرة: bank_account_id مطلوب (بنكنا الذي نسحب منه)
                -- للشيكات الواردة: bank_account_id NULL حتى تُودع لاحقاً
                CASE WHEN v_grp.direction = 'out' THEN v_line.bank_account_id ELSE NULL END,
                v_line.drawer_bank_name,
                CASE WHEN v_grp.direction = 'in'
                     THEN COALESCE(v_line.drawer_name, (SELECT name FROM public.customers WHERE id = v_grp.customer_id))
                     ELSE NULL
                END,
                CASE WHEN v_grp.direction = 'out'
                     THEN COALESCE(v_line.beneficiary_name, (SELECT name FROM public.suppliers WHERE id = v_grp.supplier_id))
                     ELSE NULL
                END,
                v_grp.customer_id, v_grp.supplier_id,
                v_line.amount, v_grp.currency_id, v_grp.exchange_rate,
                v_line.cheque_issue_date, v_line.cheque_due_date,
                CASE WHEN v_grp.direction = 'in' THEN v_grp.group_date ELSE NULL END,
                CASE WHEN v_grp.direction = 'in' THEN 'received' ELSE 'issued' END,
                v_je_id, p_actor_id, now()
            )
            RETURNING id INTO v_cheque_id;

            -- ربط الشيك بالبند
            UPDATE public.payment_group_lines SET cheque_id = v_cheque_id WHERE id = v_line.id;

            -- سطر القيد للشيك
            IF v_grp.direction = 'in' THEN
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_line_acc, v_base_amt, 0, 'استلام شيك (' || v_line.cheque_number || ') - ' || v_voucher_num);
            ELSE
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_line_acc, 0, v_base_amt, 'إصدار شيك (' || v_line.cheque_number || ') - ' || v_voucher_num);
            END IF;
            v_je_lines_count := v_je_lines_count + 1;

            -- إنشاء سند payment فرعي
            INSERT INTO public.payments (
                company_id, invoice_id, payment_type, amount, allocated_amount, currency_id, exchange_rate,
                payment_date, method, reference, voucher_number, description,
                customer_id, supplier_id, bank_account_id, journal_entry_id,
                payment_group_id, status, created_by, confirmed_by, confirmed_at
            ) VALUES (
                v_grp.company_id, NULL,
                CASE WHEN v_grp.direction = 'in' THEN 'receive' ELSE 'pay' END,
                v_line.amount, 0, v_grp.currency_id, v_grp.exchange_rate,
                v_grp.group_date, 'cheque', v_line.reference, v_voucher_num,
                COALESCE(v_line.notes, v_grp.notes),
                v_grp.customer_id, v_grp.supplier_id,
                v_line.bank_account_id, v_je_id,
                v_grp.id, 'confirmed', p_actor_id, p_actor_id, now()
            )
            RETURNING id INTO v_pay_id;

            UPDATE public.payment_group_lines
               SET generated_payment_id = v_pay_id
             WHERE id = v_line.id;

        ELSE
            -- معالجة cash / bank / card / wallet
            IF v_line.cash_register_id IS NOT NULL THEN
                SELECT account_id INTO v_line_acc FROM public.cash_registers WHERE id = v_line.cash_register_id;

                -- [إصلاح P0-2] قفل الوردية قبل التحديث
                IF v_line.cash_register_shift_id IS NOT NULL THEN
                    SELECT * INTO v_shift
                      FROM public.cash_register_shifts
                     WHERE id = v_line.cash_register_shift_id
                       AND status = 'open'
                     FOR UPDATE;

                    IF v_shift.id IS NULL THEN
                        RAISE EXCEPTION 'Cash register shift % is not open', v_line.cash_register_shift_id;
                    END IF;

                    UPDATE public.cash_register_shifts
                       SET total_receipts = total_receipts + CASE WHEN v_grp.direction = 'in' THEN v_line.amount ELSE 0 END,
                           total_payments = total_payments + CASE WHEN v_grp.direction = 'out' THEN v_line.amount ELSE 0 END
                     WHERE id = v_line.cash_register_shift_id;
                END IF;

            ELSIF v_line.bank_account_id IS NOT NULL THEN
                SELECT account_id INTO v_line_acc FROM public.bank_accounts WHERE id = v_line.bank_account_id;

                v_bat_num := 'BNK-' || v_voucher_num;
                INSERT INTO public.bank_account_transactions (
                    company_id, bank_account_id, transaction_number, transaction_date,
                    transaction_type, direction, amount, currency_id, exchange_rate,
                    counter_account_id, source_type, source_id, movement_stage,
                    reference_number, journal_entry_id, status, description, created_by, posted_by, posted_at
                ) VALUES (
                    v_grp.company_id, v_line.bank_account_id, v_bat_num, v_grp.group_date,
                    CASE WHEN v_grp.direction = 'in' THEN 'receipt' ELSE 'payment' END,
                    v_grp.direction, v_line.amount, v_grp.currency_id, v_grp.exchange_rate,
                    v_party_acc, 'payment', v_grp.id, 'cleared',
                    v_line.reference, v_je_id, 'posted',
                    'حركة بنكية من دفع مختلط ' || v_grp.group_number, p_actor_id, p_actor_id, now()
                )
                RETURNING id INTO v_bat_id;
            END IF;

            -- سطر القيد لهذه الوسيلة
            IF v_grp.direction = 'in' THEN
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_line_acc, v_base_amt, 0, 'استلام (' || v_line.method || ') - ' || v_voucher_num);
            ELSE
                INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
                VALUES (v_je_id, v_line_acc, 0, v_base_amt, 'صرف (' || v_line.method || ') - ' || v_voucher_num);
            END IF;
            v_je_lines_count := v_je_lines_count + 1;

            -- إنشاء سند payment فرعي
            INSERT INTO public.payments (
                company_id, invoice_id, payment_type, amount, allocated_amount, currency_id, exchange_rate,
                payment_date, method, reference, voucher_number, description,
                customer_id, supplier_id, cash_register_id, cash_register_shift_id,
                bank_account_id, bank_transaction_id, journal_entry_id,
                payment_group_id, status, created_by, confirmed_by, confirmed_at
            ) VALUES (
                v_grp.company_id, NULL,
                CASE WHEN v_grp.direction = 'in' THEN 'receive' ELSE 'pay' END,
                v_line.amount, 0, v_grp.currency_id, v_grp.exchange_rate,
                v_grp.group_date, v_line.method, v_line.reference, v_voucher_num,
                COALESCE(v_line.notes, v_grp.notes),
                v_grp.customer_id, v_grp.supplier_id, v_line.cash_register_id, v_line.cash_register_shift_id,
                v_line.bank_account_id, v_bat_id, v_je_id,
                v_grp.id, 'confirmed', p_actor_id, p_actor_id, now()
            )
            RETURNING id INTO v_pay_id;

            UPDATE public.payment_group_lines
               SET generated_payment_id = v_pay_id
             WHERE id = v_line.id;
        END IF;

        -- توزيع مبلغ هذا الجزء على الفواتير المستهدفة بالترتيب
        v_alloc_pool := v_line.amount;
        FOR v_tgt IN
            SELECT pgt.*,
                   COALESCE((SELECT SUM(pa.allocated_amount)
                               FROM public.payment_allocations pa
                               JOIN public.payments p ON p.id = pa.payment_id
                              WHERE pa.invoice_id = pgt.invoice_id
                                AND p.payment_group_id = v_grp.id
                                AND pa.status = 'active'), 0) AS already_covered_in_grp
              FROM public.payment_group_targets pgt
             WHERE pgt.payment_group_id = v_grp.id
             ORDER BY pgt.id ASC
        LOOP
            EXIT WHEN v_alloc_pool <= 0.005;

            v_tgt_rem := ROUND(v_tgt.allocated_amount - v_tgt.already_covered_in_grp, 2);
            IF v_tgt_rem <= 0 THEN CONTINUE; END IF;

            v_take := LEAST(v_alloc_pool, v_tgt_rem);
            PERFORM public.fn_allocate_payment(v_pay_id, v_tgt.invoice_id, v_take, p_actor_id, 'سداد مختلط ' || v_grp.group_number);
            v_alloc_pool := ROUND(v_alloc_pool - v_take, 2);
        END LOOP;
    END LOOP;

    -- ترحيل القيد إذا كان له بنود
    IF v_je_lines_count > 0 THEN
        UPDATE public.journal_entries
           SET status = 'posted', posted_at = now()
         WHERE id = v_je_id;
    ELSE
        -- لا توجد بنود (غير متوقع لكن للحماية)
        DELETE FROM public.journal_entries WHERE id = v_je_id;
        v_je_id := NULL;
    END IF;

    UPDATE public.payment_groups
       SET status = 'confirmed',
           journal_entry_id = v_je_id,
           confirmed_by = p_actor_id,
           confirmed_at = now()
     WHERE id = v_grp.id;

    RETURN v_je_id;
END;
$$;

-- =====================================================================
-- 14) [جديد P1-2] دالة إلغاء مجموعة الدفع المختلط
--     تعكس القيود، تلغي السندات الفرعية، تعكس التوزيعات، تلغي الشيكات
-- =====================================================================
CREATE OR REPLACE FUNCTION public.fn_cancel_payment_group(
    p_group_id uuid,
    p_actor_id uuid DEFAULT NULL,
    p_reason text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_grp              RECORD;
    v_orig_je          RECORD;
    v_entry_number     integer;
    v_rev_je_id        uuid;
    v_line             RECORD;
    v_alloc            RECORD;
    v_bat              RECORD;
    v_shift            RECORD;
BEGIN
    SELECT * INTO v_grp FROM public.payment_groups WHERE id = p_group_id FOR UPDATE;
    IF v_grp IS NULL THEN
        RAISE EXCEPTION 'Payment group % not found', p_group_id;
    END IF;
    IF v_grp.status <> 'confirmed' THEN
        RAISE EXCEPTION 'Only confirmed payment groups can be cancelled (current=%)', v_grp.status;
    END IF;

    -- 1) إنشاء قيد عكس للقيد الأصلي
    SELECT * INTO v_orig_je FROM public.journal_entries WHERE id = v_grp.journal_entry_id;

    IF v_orig_je.id IS NOT NULL THEN
        SELECT COALESCE(MAX(entry_number), 0) + 1 INTO v_entry_number
          FROM public.journal_entries WHERE company_id = v_grp.company_id;

        INSERT INTO public.journal_entries (
            company_id, entry_number, entry_date, description,
            source_type, source_id, status, created_by
        ) VALUES (
            v_grp.company_id, v_entry_number, CURRENT_DATE,
            'إلغاء سداد مختلط (' || v_grp.group_number || ')',
            CASE WHEN v_grp.direction = 'in' THEN 'sales_payment' ELSE 'purchase_payment' END,
            v_grp.id, 'draft', p_actor_id
        )
        RETURNING id INTO v_rev_je_id;

        -- عكس بنود القيد الأصلي
        INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
        SELECT v_rev_je_id, account_id, credit, debit, 'عكس: ' || COALESCE(description, '')
          FROM public.journal_entry_lines
         WHERE journal_entry_id = v_orig_je.id;

        UPDATE public.journal_entries
           SET status = 'posted', posted_at = now()
         WHERE id = v_rev_je_id;
    END IF;

    -- 2) عكس التوزيعات لكل سند فرعي في المجموعة
    FOR v_alloc IN
        SELECT pa.*
          FROM public.payment_allocations pa
          JOIN public.payments p ON p.id = pa.payment_id
         WHERE p.payment_group_id = v_grp.id
           AND pa.status = 'active'
    LOOP
        PERFORM public.fn_reverse_payment_allocation(v_alloc.id, p_actor_id, 'إلغاء مجموعة الدفع ' || v_grp.group_number);
    END LOOP;

    -- 3) إلغاء السندات الفرعية المنشأة + عكس حركات البنك + عكس الشيكات
    FOR v_line IN
        SELECT * FROM public.payment_group_lines
         WHERE payment_group_id = v_grp.id
         ORDER BY sort_order ASC, id ASC
    LOOP
        -- عكس حركة البنك إن وُجدت
        IF v_line.method IN ('bank', 'card', 'wallet') AND v_line.bank_account_id IS NOT NULL THEN
            SELECT id INTO v_bat FROM public.bank_account_transactions
             WHERE source_type = 'payment' AND source_id = v_grp.id
               AND bank_account_id = v_line.bank_account_id
             ORDER BY created_at DESC LIMIT 1;

            IF v_bat IS NOT NULL THEN
                UPDATE public.bank_account_transactions
                   SET status = 'cancelled', cancelled_by = p_actor_id, cancelled_at = now()
                 WHERE id = v_bat;
            END IF;
        END IF;

        -- عكس تحديث الوردية
        IF v_line.cash_register_shift_id IS NOT NULL THEN
            SELECT * INTO v_shift FROM public.cash_register_shifts
             WHERE id = v_line.cash_register_shift_id FOR UPDATE;

            IF v_shift.id IS NOT NULL THEN
                UPDATE public.cash_register_shifts
                   SET total_receipts = GREATEST(0, total_receipts - CASE WHEN v_grp.direction = 'in' THEN v_line.amount ELSE 0 END),
                       total_payments = GREATEST(0, total_payments - CASE WHEN v_grp.direction = 'out' THEN v_line.amount ELSE 0 END)
                 WHERE id = v_line.cash_register_shift_id;
            END IF;
        END IF;

        -- إلغاء الشيك
        IF v_line.cheque_id IS NOT NULL THEN
            UPDATE public.cheques
               SET status = 'cancelled'
             WHERE id = v_line.cheque_id;
        END IF;

        -- إلغاء السند الفرعي
        IF v_line.generated_payment_id IS NOT NULL THEN
            UPDATE public.payments
               SET status = 'cancelled', cancelled_by = p_actor_id, cancelled_at = now()
             WHERE id = v_line.generated_payment_id;
        END IF;
    END LOOP;

    -- 4) تحديث حالة المجموعة
    UPDATE public.payment_groups
       SET status = 'cancelled',
           cancelled_by = p_actor_id,
           cancelled_at = now(),
           cancel_reason = p_reason,
           reversal_journal_entry_id = v_rev_je_id
     WHERE id = v_grp.id;

    RETURN v_rev_je_id;
END;
$$;

-- =====================================================================
-- 15) Views للتقارير
-- =====================================================================
CREATE OR REPLACE VIEW public.v_unallocated_payments AS
SELECT
    p.id AS payment_id,
    p.company_id,
    p.voucher_number,
    p.payment_date,
    p.payment_type,
    p.method,
    p.customer_id,
    c.name AS customer_name,
    p.supplier_id,
    s.name AS supplier_name,
    p.currency_id,
    cu.code AS currency_code,
    p.exchange_rate,
    p.amount AS total_payment_amount,
    p.allocated_amount,
    ROUND(p.amount - p.allocated_amount, 2) AS unallocated_amount
FROM public.payments p
LEFT JOIN public.customers c ON c.id = p.customer_id
LEFT JOIN public.suppliers s ON s.id = p.supplier_id
LEFT JOIN public.currencies cu ON cu.id = p.currency_id
WHERE p.status = 'confirmed'
  AND (p.amount - p.allocated_amount) > 0.005;

CREATE OR REPLACE VIEW public.v_invoice_payment_allocations AS
SELECT
    pa.id AS allocation_id,
    pa.company_id,
    pa.invoice_id,
    i.invoice_number,
    i.invoice_type,
    pa.payment_id,
    p.voucher_number,
    p.payment_date,
    p.method,
    p.payment_group_id,
    pa.allocation_date,
    pa.allocated_amount,
    pa.invoice_amount,
    pa.allocation_exchange_rate,
    pa.status
FROM public.payment_allocations pa
JOIN public.invoices i ON i.id = pa.invoice_id
JOIN public.payments p ON p.id = pa.payment_id;

-- View جديد: ملخص مجموعات الدفع
CREATE OR REPLACE VIEW public.v_payment_groups_summary AS
SELECT
    pg.id AS group_id,
    pg.company_id,
    pg.group_number,
    pg.group_date,
    pg.direction,
    pg.party_type,
    pg.customer_id,
    c.name AS customer_name,
    pg.supplier_id,
    s.name AS supplier_name,
    pg.currency_id,
    cu.code AS currency_code,
    pg.total_amount,
    pg.status,
    pg.journal_entry_id,
    pg.reversal_journal_entry_id,
    (SELECT COUNT(*) FROM public.payment_group_lines pgl WHERE pgl.payment_group_id = pg.id) AS line_count,
    (SELECT COUNT(*) FROM public.payment_group_targets pgt WHERE pgt.payment_group_id = pg.id) AS target_count,
    pg.confirmed_at,
    pg.cancelled_at,
    pg.cancel_reason
FROM public.payment_groups pg
LEFT JOIN public.customers c ON c.id = pg.customer_id
LEFT JOIN public.suppliers s ON s.id = pg.supplier_id
LEFT JOIN public.currencies cu ON cu.id = pg.currency_id;

-- =====================================================================
-- 16) إعدادات الترقيم
-- =====================================================================
INSERT INTO public.settings (company_id, key, value)
SELECT id, 'numbering_payment_group_prefix', to_jsonb('SPG-'::text)
  FROM public.companies
ON CONFLICT (company_id, key) DO NOTHING;

-- =====================================================================
-- 17) فهرسة إضافية على payments.payment_group_id
-- =====================================================================
CREATE INDEX IF NOT EXISTS idx_payments_group
    ON public.payments (payment_group_id)
    WHERE payment_group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_allocated
    ON public.payments (company_id, status, allocated_amount)
    WHERE status = 'confirmed';

-- =====================================================================
-- ملاحظات ختامية:
--
-- 1) عند استخدام credit_balance، يجب أن يكون السند المصدر قد قيّد الدفعات المقدمة
--    في الحساب 2131 (للعملاء) أو 1129 (للموردين). إذا استخدمت حسابات مختلفة،
--    عدّل fn_confirm_payment_group و fn_cancel_payment_group.
--
-- 2) الشيكات الصادرة تتطلب bank_account_id في payment_group_lines (بنكنا الذي نسحب منه).
--    الشيكات الواردة تتطلب drawer_bank_name و drawer_name.
--
-- 3) دالة fn_cancel_payment_group تعكس كل القيود والحركات، لكنها لا تحذف السجلات.
--    كل ما يُفعله هو تحديث الحالات إلى cancelled/reversed.
--
-- 4) جميع الجداول الجديدة لها audit triggers و updated_at triggers.
--
-- 5) التحقق من company_id مطبّق على payment_group_lines و payment_group_targets
--    و payment_allocations عبر BEFORE INSERT/UPDATE triggers.
--
-- 6) للأداء: v_payment_groups_summary قد يكون بطيئاً على مجموعات كبيرة.
--    يمكن تحويله إلى materialized view إن لزم.
-- =====================================================================
