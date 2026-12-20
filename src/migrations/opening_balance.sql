BEGIN;

-- ============================================================================
-- 1) تحديث القيود (Constraints) لدعم 'opening_balance' ومنع التكرار (Idempotency)
-- ============================================================================

ALTER TABLE public.journal_entries
    DROP CONSTRAINT IF EXISTS journal_entries_source_type_check;

ALTER TABLE public.journal_entries
    ADD CONSTRAINT journal_entries_source_type_check CHECK (
        source_type IS NULL OR source_type::text = ANY (ARRAY[
            'sales', 'purchase', 'payment', 'expense', 'sale_return', 'purchase_return',
            'manual', 'adjustment', 'opening_balance',
            'sales_invoice', 'sale_cogs', 'purchase_payment', 'sales_payment',
            'purchase_invoice', 'goods_receipt', 'credit_note', 'debit_note',
            'payroll', 'depreciation', 'asset_disposal', 'asset_purchase', 'asset_maintenance',
            'custody', 'custody_settlement', 'advance', 'advance_payment',
            'cash_transfer', 'cash_transfer_dispatch', 'cash_transfer_receipt',
            'bank_transaction', 'bank_opening', 'cash_register_opening', 'cheque',
            'cash_shift_variance', 'bank_reconciliation', 'manufacturing', 'production_order',
            'material_issue', 'production_receipt', 'scrap', 'service_contract', 'work_order',
            'project_cost', 'progress_claim', 'subcontractor_bill', 'period_closing'
        ]::text[])
    );

ALTER TABLE public.invoices
    DROP CONSTRAINT IF EXISTS invoices_reference_type_check;

ALTER TABLE public.invoices
    ADD CONSTRAINT invoices_reference_type_check CHECK (
        reference_type IS NULL OR reference_type::text = ANY (ARRAY[
            'sales_order', 'purchase_order', 'delivery_note', 'manual', 'other',
            'opening_balance', 'service_contract', 'work_order',
            'progress_claim', 'subcontractor_bill'
        ]::text[])
    );

ALTER TABLE public.journal_entries
    ADD COLUMN IF NOT EXISTS idempotency_key character varying(100);

CREATE UNIQUE INDEX IF NOT EXISTS uq_je_idempotency
    ON public.journal_entries (company_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;


-- ============================================================================
-- 2) دالة الترحيل الذرّي للأرصدة الافتتاحية: fn_post_opening_balances
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_post_opening_balances(
    p_company_id              uuid,
    p_opening_date            date,
    p_payload                 jsonb,
    p_actor_id                uuid DEFAULT NULL,
    p_auto_balance_account_id uuid DEFAULT NULL,
    p_description             text DEFAULT 'قيد الأرصدة الافتتاحية',
    p_idempotency_key         character varying(100) DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_base_currency_id uuid;
    v_existing_je      RECORD;
    v_je_id            uuid;
    v_entry_number     integer;

    v_elem             jsonb;
    v_idx              integer;
    v_amt              numeric(14,2);
    v_rate             numeric(18,6);
    v_base_amt         numeric(14,2);
    v_curr_id          uuid;
    v_cc_id            uuid;

    -- متغيرات الصناديق والبنوك
    v_cr               RECORD;
    v_ba               RECORD;

    -- متغيرات المخزون
    v_wh               RECORD;
    v_prod             RECORD;
    v_qty              numeric(14,3);
    v_unit_cost        numeric(14,2);
    v_batch_num        character varying(100);
    v_exp_date         date;
    v_batch_id         uuid;
    v_inv_acc          uuid;

    -- متغيرات العملاء والموردين والفواتير
    v_cust             RECORD;
    v_sup              RECORD;
    v_inv_id           uuid;
    v_inv_num          character varying(50);
    v_due_date         date;
    v_seq              bigint;
    v_party_acc        uuid;

    -- متغيرات السطور الأخرى والتوازن
    v_acc_exists       boolean;
    v_debit            numeric(14,2);
    v_credit           numeric(14,2);
    v_total_debit      numeric(14,2) := 0;
    v_total_credit     numeric(14,2) := 0;
    v_diff             numeric(14,2);

    -- عدادات الملخص
    v_cnt_cash         integer := 0;
    v_cnt_bank         integer := 0;
    v_cnt_inv          integer := 0;
    v_cnt_cust         integer := 0;
    v_cnt_sup          integer := 0;
    v_cnt_other        integer := 0;
BEGIN
    IF p_company_id IS NULL THEN
        RAISE EXCEPTION 'p_company_id is required';
    END IF;
    IF p_opening_date IS NULL THEN
        RAISE EXCEPTION 'p_opening_date is required';
    END IF;
    IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' THEN
        RAISE EXCEPTION 'p_payload must be a JSON object';
    END IF;

    -- قفل استشاري لمنع تضارب entry_number لنفس الشركة عند التنفيذ المتزامن
    PERFORM pg_advisory_xact_lock(hashtext(p_company_id::text));

    SELECT currency_id INTO v_base_currency_id
      FROM public.companies
     WHERE id = p_company_id;

    IF v_base_currency_id IS NULL THEN
        RAISE EXCEPTION 'Company % not found', p_company_id;
    END IF;

    -- حماية ضد التكرار عبر idempotency_key
    IF p_idempotency_key IS NOT NULL AND btrim(p_idempotency_key) <> '' THEN
        SELECT id, entry_number, entry_number_display, status
          INTO v_existing_je
          FROM public.journal_entries
         WHERE company_id = p_company_id
           AND idempotency_key = p_idempotency_key;

        IF v_existing_je.id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'idempotent_replay', true,
                'journal_entry_id', v_existing_je.id,
                'entry_number', v_existing_je.entry_number,
                'entry_number_display', v_existing_je.entry_number_display,
                'status', v_existing_je.status
            );
        END IF;
    END IF;

    -- 1) إنشاء رأس القيد المحاسبي بحالة draft
    SELECT COALESCE(MAX(entry_number), 0) + 1 INTO v_entry_number
      FROM public.journal_entries
     WHERE company_id = p_company_id;

    INSERT INTO public.journal_entries (
        company_id, entry_number, entry_date, description,
        source_type, status, idempotency_key, created_by
    ) VALUES (
        p_company_id, v_entry_number, p_opening_date,
        COALESCE(NULLIF(btrim(p_description), ''), 'قيد الأرصدة الافتتاحية'),
        'opening_balance', 'draft', NULLIF(btrim(p_idempotency_key), ''), p_actor_id
    )
    RETURNING id INTO v_je_id;

    -- ------------------------------------------------------------------------
    -- 2) الصناديق النقدية (cash_registers)
    -- ------------------------------------------------------------------------
    IF jsonb_typeof(p_payload->'cash_registers') = 'array' THEN
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payload->'cash_registers') LOOP
            v_amt   := ROUND(COALESCE((v_elem->>'amount')::numeric, 0), 2);
            v_cc_id := NULLIF(v_elem->>'cost_center_id', '')::uuid;

            IF v_amt <= 0 THEN
                RAISE EXCEPTION 'Cash register opening amount must be > 0';
            END IF;

            SELECT * INTO v_cr
              FROM public.cash_registers
             WHERE id = (v_elem->>'cash_register_id')::uuid
               AND company_id = p_company_id
             FOR UPDATE;

            IF v_cr IS NULL THEN
                RAISE EXCEPTION 'Cash register % not found for company', v_elem->>'cash_register_id';
            END IF;
            IF NOT v_cr.is_active THEN
                RAISE EXCEPTION 'Cash register "%" is inactive', v_cr.name;
            END IF;
            IF v_cr.opening_journal_entry_id IS NOT NULL OR COALESCE(v_cr.opening_balance, 0) <> 0 THEN
                RAISE EXCEPTION 'Cash register "%" already has an opening balance', v_cr.name;
            END IF;

            v_rate := CASE
                WHEN v_cr.currency_id = v_base_currency_id THEN 1
                ELSE NULLIF(v_elem->>'exchange_rate', '')::numeric
            END;
            IF v_rate IS NULL OR v_rate <= 0 THEN
                RAISE EXCEPTION 'Invalid exchange_rate for cash register "%"', v_cr.name;
            END IF;

            v_base_amt := ROUND(v_amt * v_rate, 2);

            UPDATE public.cash_registers
               SET opening_balance          = v_amt,
                   opening_balance_date     = p_opening_date,
                   opening_journal_entry_id = v_je_id,
                   updated_at               = now()
             WHERE id = v_cr.id;

            INSERT INTO public.journal_entry_lines (
                journal_entry_id, account_id, cost_center_id, debit, credit, description
            ) VALUES (
                v_je_id, v_cr.account_id, v_cc_id, v_base_amt, 0,
                COALESCE(NULLIF(v_elem->>'notes', ''), 'رصيد افتتاحي - صندوق: ' || v_cr.name)
            );

            v_total_debit := v_total_debit + v_base_amt;
            v_cnt_cash := v_cnt_cash + 1;
        END LOOP;
    END IF;

    -- ------------------------------------------------------------------------
    -- 3) الحسابات البنكية (bank_accounts)
    -- ------------------------------------------------------------------------
    IF jsonb_typeof(p_payload->'bank_accounts') = 'array' THEN
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payload->'bank_accounts') LOOP
            v_amt   := ROUND(COALESCE((v_elem->>'amount')::numeric, 0), 2);
            v_cc_id := NULLIF(v_elem->>'cost_center_id', '')::uuid;

            IF v_amt <= 0 THEN
                RAISE EXCEPTION 'Bank account opening amount must be > 0';
            END IF;

            SELECT * INTO v_ba
              FROM public.bank_accounts
             WHERE id = (v_elem->>'bank_account_id')::uuid
               AND company_id = p_company_id
             FOR UPDATE;

            IF v_ba IS NULL THEN
                RAISE EXCEPTION 'Bank account % not found for company', v_elem->>'bank_account_id';
            END IF;
            IF NOT v_ba.is_active THEN
                RAISE EXCEPTION 'Bank account "%" is inactive', v_ba.account_name;
            END IF;
            IF v_ba.opening_journal_entry_id IS NOT NULL OR COALESCE(v_ba.opening_balance, 0) <> 0 THEN
                RAISE EXCEPTION 'Bank account "%" already has an opening balance', v_ba.account_name;
            END IF;

            v_rate := CASE
                WHEN v_ba.currency_id = v_base_currency_id THEN 1
                ELSE NULLIF(v_elem->>'exchange_rate', '')::numeric
            END;
            IF v_rate IS NULL OR v_rate <= 0 THEN
                RAISE EXCEPTION 'Invalid exchange_rate for bank account "%"', v_ba.account_name;
            END IF;

            v_base_amt := ROUND(v_amt * v_rate, 2);

            UPDATE public.bank_accounts
               SET opening_balance          = v_amt,
                   opening_balance_date     = p_opening_date,
                   opening_journal_entry_id = v_je_id,
                   updated_at               = now()
             WHERE id = v_ba.id;

            INSERT INTO public.journal_entry_lines (
                journal_entry_id, account_id, cost_center_id, debit, credit, description
            ) VALUES (
                v_je_id, v_ba.account_id, v_cc_id, v_base_amt, 0,
                COALESCE(NULLIF(v_elem->>'notes', ''), 'رصيد افتتاحي - بنك: ' || v_ba.bank_name || ' (' || v_ba.account_name || ')')
            );

            v_total_debit := v_total_debit + v_base_amt;
            v_cnt_bank := v_cnt_bank + 1;
        END LOOP;
    END IF;

    -- ------------------------------------------------------------------------
    -- 4) المخزون (product_batches + stock_movements)
    -- ------------------------------------------------------------------------
    IF jsonb_typeof(p_payload->'inventory') = 'array' THEN
        v_idx := 0;
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payload->'inventory') LOOP
            v_idx       := v_idx + 1;
            v_qty       := ROUND(COALESCE((v_elem->>'quantity')::numeric, 0), 3);
            v_unit_cost := ROUND(COALESCE((v_elem->>'unit_cost')::numeric, 0), 2);
            v_exp_date  := NULLIF(v_elem->>'expiry_date', '')::date;
            v_cc_id     := NULLIF(v_elem->>'cost_center_id', '')::uuid;

            IF v_qty <= 0 THEN
                RAISE EXCEPTION 'Inventory opening quantity must be > 0 (row %)', v_idx;
            END IF;
            IF v_unit_cost < 0 THEN
                RAISE EXCEPTION 'Inventory unit_cost cannot be negative (row %)', v_idx;
            END IF;

            SELECT id, name, is_active INTO v_wh
              FROM public.warehouses
             WHERE id = (v_elem->>'warehouse_id')::uuid
               AND company_id = p_company_id;

            IF v_wh IS NULL OR NOT v_wh.is_active THEN
                RAISE EXCEPTION 'Active warehouse % not found for company', v_elem->>'warehouse_id';
            END IF;

            SELECT id, name, is_active, item_type, track_inventory, track_expiry, inventory_account_id, cost_price
              INTO v_prod
              FROM public.products
             WHERE id = (v_elem->>'product_id')::uuid
               AND company_id = p_company_id
             FOR UPDATE;

            IF v_prod IS NULL THEN
                RAISE EXCEPTION 'Product % not found for company', v_elem->>'product_id';
            END IF;
            IF NOT v_prod.is_active THEN
                RAISE EXCEPTION 'Product "%" is inactive', v_prod.name;
            END IF;
            IF v_prod.item_type = 'service' OR NOT v_prod.track_inventory THEN
                RAISE EXCEPTION 'Product "%" does not track inventory', v_prod.name;
            END IF;
            IF COALESCE(v_prod.track_expiry, true) AND v_exp_date IS NULL THEN
                RAISE EXCEPTION 'expiry_date is required for product "%" (track_expiry=true)', v_prod.name;
            END IF;

            v_batch_num := COALESCE(
                NULLIF(btrim(v_elem->>'batch_number'), ''),
                'OPN-' || to_char(p_opening_date, 'YYYYMMDD') || '-' || LPAD(v_idx::text, 4, '0')
            );

            IF EXISTS (
                SELECT 1 FROM public.product_batches
                 WHERE product_id = v_prod.id
                   AND warehouse_id = v_wh.id
                   AND batch_number = v_batch_num
            ) THEN
                RAISE EXCEPTION 'Batch "%" already exists for product "%" in warehouse "%"',
                    v_batch_num, v_prod.name, v_wh.name;
            END IF;

            INSERT INTO public.product_batches (
                company_id, product_id, warehouse_id, batch_number,
                expiry_date, cost_price, cost_price_base, quantity
            ) VALUES (
                p_company_id, v_prod.id, v_wh.id, v_batch_num,
                v_exp_date, v_unit_cost, v_unit_cost, v_qty
            )
            RETURNING id INTO v_batch_id;

            INSERT INTO public.stock_movements (
                company_id, warehouse_id, batch_id, movement_type,
                quantity, unit_cost, reference_type, reference_id, movement_date, created_by
            ) VALUES (
                p_company_id, v_wh.id, v_batch_id, 'opening_balance',
                v_qty, v_unit_cost, 'opening_balance', v_je_id, p_opening_date, p_actor_id
            );

            IF COALESCE(v_prod.cost_price, 0) = 0 AND v_unit_cost > 0 THEN
                UPDATE public.products
                   SET cost_price = v_unit_cost
                 WHERE id = v_prod.id;
            END IF;

            v_base_amt := ROUND(v_qty * v_unit_cost, 2);
            IF v_base_amt > 0 THEN
                v_inv_acc := COALESCE(
                    v_prod.inventory_account_id,
                    public.fn_ensure_account(p_company_id, '113', 'المخزون', 'asset', '11')
                );

                INSERT INTO public.journal_entry_lines (
                    journal_entry_id, account_id, cost_center_id, debit, credit, description
                ) VALUES (
                    v_je_id, v_inv_acc, v_cc_id, v_base_amt, 0,
                    'رصيد افتتاحي - مخزون: ' || v_prod.name || ' (دفعة ' || v_batch_num || ')'
                );

                v_total_debit := v_total_debit + v_base_amt;
            END IF;

            v_cnt_inv := v_cnt_inv + 1;
        END LOOP;
    END IF;

    -- ------------------------------------------------------------------------
    -- 5) ذمم العملاء (customers -> invoices + invoice_items)
    -- ------------------------------------------------------------------------
    IF jsonb_typeof(p_payload->'customers') = 'array' THEN
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payload->'customers') LOOP
            v_amt      := ROUND(COALESCE((v_elem->>'amount')::numeric, 0), 2);
            v_curr_id  := COALESCE(NULLIF(v_elem->>'currency_id', '')::uuid, v_base_currency_id);
            v_due_date := COALESCE(NULLIF(v_elem->>'due_date', '')::date, p_opening_date);
            v_cc_id    := NULLIF(v_elem->>'cost_center_id', '')::uuid;

            IF v_amt <= 0 THEN
                RAISE EXCEPTION 'Customer opening balance must be > 0';
            END IF;

            SELECT id, name, account_id, is_active INTO v_cust
              FROM public.customers
             WHERE id = (v_elem->>'customer_id')::uuid
               AND company_id = p_company_id;

            IF v_cust IS NULL THEN
                RAISE EXCEPTION 'Customer % not found for company', v_elem->>'customer_id';
            END IF;
            IF v_cust.is_active IS DISTINCT FROM TRUE THEN
                RAISE EXCEPTION 'Customer "%" is inactive', v_cust.name;
            END IF;

            v_rate := CASE
                WHEN v_curr_id = v_base_currency_id THEN 1
                ELSE NULLIF(v_elem->>'exchange_rate', '')::numeric
            END;
            IF v_rate IS NULL OR v_rate <= 0 THEN
                RAISE EXCEPTION 'Invalid exchange_rate for customer "%"', v_cust.name;
            END IF;

            v_base_amt := ROUND(v_amt * v_rate, 2);

            v_inv_num := NULLIF(btrim(v_elem->>'invoice_number'), '');
            IF v_inv_num IS NULL THEN
                INSERT INTO public.company_sequences (company_id, seq_name, next_value)
                VALUES (p_company_id, 'opening_ar', 2)
                ON CONFLICT (company_id, seq_name)
                DO UPDATE SET next_value = public.company_sequences.next_value + 1
                RETURNING next_value - 1 INTO v_seq;

                v_inv_num := 'OPN-AR-' || to_char(p_opening_date, 'YYYYMMDD') || '-' || LPAD(v_seq::text, 4, '0');
            END IF;

            INSERT INTO public.invoices (
                company_id, invoice_number, invoice_type, reference_type, reference_id,
                customer_id, invoice_date, due_date, currency_id, exchange_rate,
                total, paid_amount, status, journal_entry_id
            ) VALUES (
                p_company_id, v_inv_num, 'sale', 'opening_balance', NULL,
                v_cust.id, p_opening_date, v_due_date, v_curr_id, v_rate,
                v_amt, 0, 'unpaid', v_je_id
            )
            RETURNING id INTO v_inv_id;

            INSERT INTO public.invoice_items (
                invoice_id, product_id, description, quantity, unit_price, net_unit_price,
                tax_rate, tax_amount, line_total, cost_center_id, sort_order
            ) VALUES (
                v_inv_id, NULL,
                COALESCE(NULLIF(v_elem->>'notes', ''), 'رصيد افتتاحي - عميل: ' || v_cust.name),
                1, v_amt, v_amt, 0, 0, v_amt, v_cc_id, 1
            );

            v_party_acc := COALESCE(
                v_cust.account_id,
                public.fn_ensure_account(p_company_id, '1121', 'ذمم العملاء', 'asset', '11')
            );

            INSERT INTO public.journal_entry_lines (
                journal_entry_id, account_id, cost_center_id, debit, credit, description
            ) VALUES (
                v_je_id, v_party_acc, v_cc_id, v_base_amt, 0,
                'رصيد افتتاحي - عميل: ' || v_cust.name || ' (' || v_inv_num || ')'
            );

            v_total_debit := v_total_debit + v_base_amt;
            v_cnt_cust := v_cnt_cust + 1;
        END LOOP;
    END IF;

    -- ------------------------------------------------------------------------
    -- 6) ذمم الموردين (suppliers -> invoices + invoice_items)
    -- ------------------------------------------------------------------------
    IF jsonb_typeof(p_payload->'suppliers') = 'array' THEN
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payload->'suppliers') LOOP
            v_amt      := ROUND(COALESCE((v_elem->>'amount')::numeric, 0), 2);
            v_curr_id  := COALESCE(NULLIF(v_elem->>'currency_id', '')::uuid, v_base_currency_id);
            v_due_date := COALESCE(NULLIF(v_elem->>'due_date', '')::date, p_opening_date);
            v_cc_id    := NULLIF(v_elem->>'cost_center_id', '')::uuid;

            IF v_amt <= 0 THEN
                RAISE EXCEPTION 'Supplier opening balance must be > 0';
            END IF;

            SELECT id, name, account_id, is_active INTO v_sup
              FROM public.suppliers
             WHERE id = (v_elem->>'supplier_id')::uuid
               AND company_id = p_company_id;

            IF v_sup IS NULL THEN
                RAISE EXCEPTION 'Supplier % not found for company', v_elem->>'supplier_id';
            END IF;
            IF v_sup.is_active IS DISTINCT FROM TRUE THEN
                RAISE EXCEPTION 'Supplier "%" is inactive', v_sup.name;
            END IF;

            v_rate := CASE
                WHEN v_curr_id = v_base_currency_id THEN 1
                ELSE NULLIF(v_elem->>'exchange_rate', '')::numeric
            END;
            IF v_rate IS NULL OR v_rate <= 0 THEN
                RAISE EXCEPTION 'Invalid exchange_rate for supplier "%"', v_sup.name;
            END IF;

            v_base_amt := ROUND(v_amt * v_rate, 2);

            v_inv_num := NULLIF(btrim(v_elem->>'invoice_number'), '');
            IF v_inv_num IS NULL THEN
                INSERT INTO public.company_sequences (company_id, seq_name, next_value)
                VALUES (p_company_id, 'opening_ap', 2)
                ON CONFLICT (company_id, seq_name)
                DO UPDATE SET next_value = public.company_sequences.next_value + 1
                RETURNING next_value - 1 INTO v_seq;

                v_inv_num := 'OPN-AP-' || to_char(p_opening_date, 'YYYYMMDD') || '-' || LPAD(v_seq::text, 4, '0');
            END IF;

            INSERT INTO public.invoices (
                company_id, invoice_number, invoice_type, reference_type, reference_id,
                supplier_id, invoice_date, due_date, currency_id, exchange_rate,
                total, paid_amount, status, journal_entry_id
            ) VALUES (
                p_company_id, v_inv_num, 'purchase', 'opening_balance', NULL,
                v_sup.id, p_opening_date, v_due_date, v_curr_id, v_rate,
                v_amt, 0, 'unpaid', v_je_id
            )
            RETURNING id INTO v_inv_id;

            INSERT INTO public.invoice_items (
                invoice_id, product_id, description, quantity, unit_price, net_unit_price,
                tax_rate, tax_amount, line_total, cost_center_id, sort_order
            ) VALUES (
                v_inv_id, NULL,
                COALESCE(NULLIF(v_elem->>'notes', ''), 'رصيد افتتاحي - مورد: ' || v_sup.name),
                1, v_amt, v_amt, 0, 0, v_amt, v_cc_id, 1
            );

            v_party_acc := COALESCE(
                v_sup.account_id,
                public.fn_ensure_account(p_company_id, '2111', 'ذمم الموردين ومقاولي الباطن', 'liability', '21')
            );

            INSERT INTO public.journal_entry_lines (
                journal_entry_id, account_id, cost_center_id, debit, credit, description
            ) VALUES (
                v_je_id, v_party_acc, v_cc_id, 0, v_base_amt,
                'رصيد افتتاحي - مورد: ' || v_sup.name || ' (' || v_inv_num || ')'
            );

            v_total_credit := v_total_credit + v_base_amt;
            v_cnt_sup := v_cnt_sup + 1;
        END LOOP;
    END IF;

    -- ------------------------------------------------------------------------
    -- 7) الحسابات الأخرى (رأس المال، الأرباح المبقاة، القروض، الأصول الأخرى...)
    -- ------------------------------------------------------------------------
    IF jsonb_typeof(p_payload->'other_lines') = 'array' THEN
        FOR v_elem IN SELECT * FROM jsonb_array_elements(p_payload->'other_lines') LOOP
            v_debit  := ROUND(COALESCE((v_elem->>'debit')::numeric, 0), 2);
            v_credit := ROUND(COALESCE((v_elem->>'credit')::numeric, 0), 2);
            v_cc_id  := NULLIF(v_elem->>'cost_center_id', '')::uuid;

            IF v_debit < 0 OR v_credit < 0
               OR (v_debit = 0 AND v_credit = 0)
               OR (v_debit > 0 AND v_credit > 0) THEN
                RAISE EXCEPTION 'Other opening-balance lines must have a positive debit or credit, but not both';
            END IF;

            SELECT EXISTS (
                SELECT 1 FROM public.chart_of_accounts
                 WHERE id = (v_elem->>'account_id')::uuid
                   AND company_id = p_company_id
                   AND is_active = TRUE
                   AND account_type IN ('asset', 'liability', 'equity')
                   AND NOT EXISTS (
                       SELECT 1 FROM public.chart_of_accounts child
                        WHERE child.parent_id = chart_of_accounts.id
                          AND child.company_id = chart_of_accounts.company_id
                   )
            ) INTO v_acc_exists;

            IF NOT v_acc_exists THEN
                RAISE EXCEPTION 'Account % must be active, postable, and a balance-sheet account in company %',
                    v_elem->>'account_id', p_company_id;
            END IF;

            INSERT INTO public.journal_entry_lines (
                journal_entry_id, account_id, cost_center_id, debit, credit, description
            ) VALUES (
                v_je_id,
                (v_elem->>'account_id')::uuid,
                v_cc_id,
                v_debit,
                v_credit,
                COALESCE(NULLIF(v_elem->>'description', ''), 'رصيد افتتاحي')
            );

            v_total_debit  := v_total_debit + v_debit;
            v_total_credit := v_total_credit + v_credit;
            v_cnt_other    := v_cnt_other + 1;
        END LOOP;
    END IF;

    -- ------------------------------------------------------------------------
    -- 8) موازنة تلقائية اختيارية (إذا مررت p_auto_balance_account_id مثل رأس المال)
    -- ------------------------------------------------------------------------
    v_diff := ROUND(v_total_debit - v_total_credit, 2);

    IF ABS(v_diff) > 0.005 AND p_auto_balance_account_id IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM public.chart_of_accounts
             WHERE id = p_auto_balance_account_id
               AND company_id = p_company_id
               AND is_active = TRUE
               AND account_type = 'equity'
               AND NOT EXISTS (
                   SELECT 1 FROM public.chart_of_accounts child
                    WHERE child.parent_id = chart_of_accounts.id
                      AND child.company_id = chart_of_accounts.company_id
               )
        ) INTO v_acc_exists;

        IF NOT v_acc_exists THEN
            RAISE EXCEPTION 'Auto-balance account % must be an active, postable equity account in company %',
                p_auto_balance_account_id, p_company_id;
        END IF;

        IF v_diff > 0 THEN
            INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
            VALUES (v_je_id, p_auto_balance_account_id, 0, v_diff, 'صافي حقوق الملكية / رأس المال الافتتاحي');
            v_total_credit := v_total_credit + v_diff;
        ELSE
            INSERT INTO public.journal_entry_lines (journal_entry_id, account_id, debit, credit, description)
            VALUES (v_je_id, p_auto_balance_account_id, ABS(v_diff), 0, 'فارق افتتاحي متمم');
            v_total_debit := v_total_debit + ABS(v_diff);
        END IF;
    END IF;

    -- ------------------------------------------------------------------------
    -- 9) ترحيل القيد (trg_journal_balance و trg_je_period_check سيتحققان من التوازن والفترة)
    -- ------------------------------------------------------------------------
    UPDATE public.journal_entries
       SET status = 'posted'
     WHERE id = v_je_id;

    RETURN jsonb_build_object(
        'idempotent_replay', false,
        'journal_entry_id', v_je_id,
        'entry_number', v_entry_number,
        'opening_date', p_opening_date,
        'total_debit', v_total_debit,
        'total_credit', v_total_credit,
        'counts', jsonb_build_object(
            'cash_registers', v_cnt_cash,
            'bank_accounts', v_cnt_bank,
            'inventory_batches', v_cnt_inv,
            'customer_invoices', v_cnt_cust,
            'supplier_invoices', v_cnt_sup,
            'other_lines', v_cnt_other
        )
    );
END;
$$;

COMMIT;