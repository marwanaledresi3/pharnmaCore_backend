CREATE OR REPLACE FUNCTION public.fn_delete_company_account(
    p_company_id    uuid,
    p_owner_user_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_is_owner boolean;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
        RAISE EXCEPTION 'Company not found';
    END IF;

    -- التحقق أن المستخدم ينتمي للشركة ويحمل دور نظامي/مالك (عدّل اسم الدور إن لزم)
    SELECT EXISTS (
        SELECT 1
          FROM public.users u
          JOIN public.user_roles ur ON ur.user_id = u.id
          JOIN public.roles r ON r.id = ur.role_id
         WHERE u.id = p_owner_user_id
           AND u.company_id = p_company_id
           AND r.company_id = p_company_id
           AND u.is_active = true
           AND (r.is_system = true OR lower(r.name) IN ('owner', 'admin', 'super_admin', 'مالك', 'مدير النظام'))
    ) INTO v_is_owner;

    IF NOT v_is_owner THEN
        RAISE EXCEPTION 'Only the company owner is authorized to delete the company account';
    END IF;

    -- 1) فك ارتباطات ذاتية/دائرية ومشغلات الحماية المانعة للحذف
    UPDATE public.rfqs SET awarded_quote_id = NULL WHERE company_id = p_company_id;
    UPDATE public.departments SET manager_id = NULL, parent_id = NULL WHERE company_id = p_company_id;
    UPDATE public.employees SET manager_id = NULL, department_id = NULL WHERE company_id = p_company_id;
    UPDATE public.cost_centers SET parent_id = NULL WHERE company_id = p_company_id;
    UPDATE public.chart_of_accounts SET parent_id = NULL WHERE company_id = p_company_id;
    UPDATE public.global_products SET created_by_company_id = NULL WHERE created_by_company_id = p_company_id;
    UPDATE public.pharma_ingredients SET created_by_company_id = NULL WHERE created_by_company_id = p_company_id;

    -- فك ترحيل القيود المرحّلة (مسموح في prevent_posted_je_modification عند التحويل لغير posted)
    UPDATE public.journal_entries
       SET status = 'draft', posted_at = NULL
     WHERE company_id = p_company_id
       AND status = 'posted';

    -- 2) حذف الجداول الفرعية بالترتيب العكسي للاعتماديات (تجنباً لـ ON DELETE RESTRICT)
    DELETE FROM public.pharma_safety_alert_acks WHERE company_id = p_company_id;
    DELETE FROM public.pos_transaction_item_batches WHERE company_id = p_company_id;
    DELETE FROM public.pos_drawer_movements WHERE company_id = p_company_id;
    DELETE FROM public.pos_transaction_items WHERE company_id = p_company_id;
    DELETE FROM public.pos_transactions WHERE company_id = p_company_id;
    DELETE FROM public.pos_sessions WHERE company_id = p_company_id;
    DELETE FROM public.pos_promotions WHERE company_id = p_company_id;

    DELETE FROM public.prescription_items WHERE company_id = p_company_id;
    DELETE FROM public.prescriptions WHERE company_id = p_company_id;
    DELETE FROM public.patient_profiles WHERE company_id = p_company_id;
    DELETE FROM public.pharma_safety_checks WHERE company_id = p_company_id;
    DELETE FROM public.pharma_product_ingredients WHERE company_id = p_company_id;

    DELETE FROM public.work_order_material_batches WHERE company_id = p_company_id;
    DELETE FROM public.work_order_materials WHERE company_id = p_company_id;
    DELETE FROM public.work_order_timesheets WHERE company_id = p_company_id;
    DELETE FROM public.work_orders WHERE company_id = p_company_id;
    DELETE FROM public.contract_billing_schedules WHERE company_id = p_company_id;
    DELETE FROM public.service_contract_items WHERE company_id = p_company_id;
    DELETE FROM public.service_contracts WHERE company_id = p_company_id;

    DELETE FROM public.subcontractor_bill_items WHERE company_id = p_company_id;
    DELETE FROM public.subcontractor_bills WHERE company_id = p_company_id;
    DELETE FROM public.subcontractor_contracts WHERE company_id = p_company_id;
    DELETE FROM public.subcontractors WHERE company_id = p_company_id;
    DELETE FROM public.progress_claim_items WHERE company_id = p_company_id;
    DELETE FROM public.progress_claims WHERE company_id = p_company_id;
    DELETE FROM public.project_material_issue_item_batches WHERE company_id = p_company_id;
    DELETE FROM public.project_material_issue_items WHERE company_id = p_company_id;
    DELETE FROM public.project_material_issues WHERE company_id = p_company_id;
    DELETE FROM public.project_progress_logs WHERE company_id = p_company_id;
    DELETE FROM public.project_variation_orders WHERE company_id = p_company_id;
    DELETE FROM public.project_boq_items WHERE company_id = p_company_id;
    DELETE FROM public.project_phases WHERE company_id = p_company_id;
    DELETE FROM public.projects WHERE company_id = p_company_id;

    DELETE FROM public.quality_inspections WHERE company_id = p_company_id;
    DELETE FROM public.production_outputs WHERE company_id = p_company_id;
    DELETE FROM public.production_labor_overhead_logs WHERE company_id = p_company_id;
    DELETE FROM public.production_consumption_item_batches WHERE company_id = p_company_id;
    DELETE FROM public.production_consumption_items WHERE company_id = p_company_id;
    DELETE FROM public.production_consumptions WHERE company_id = p_company_id;
    DELETE FROM public.production_order_materials WHERE company_id = p_company_id;
    DELETE FROM public.production_orders WHERE company_id = p_company_id;
    DELETE FROM public.bom_operations WHERE company_id = p_company_id;
    DELETE FROM public.bom_items WHERE company_id = p_company_id;
    DELETE FROM public.boms WHERE company_id = p_company_id;
    DELETE FROM public.work_centers WHERE company_id = p_company_id;

    DELETE FROM public.payment_allocations WHERE company_id = p_company_id;
    DELETE FROM public.payment_group_lines WHERE company_id = p_company_id;
    DELETE FROM public.payment_group_targets WHERE company_id = p_company_id;
    DELETE FROM public.cheque_status_history WHERE company_id = p_company_id;
    DELETE FROM public.cheques WHERE company_id = p_company_id;
    DELETE FROM public.payments WHERE company_id = p_company_id;
    DELETE FROM public.payment_groups WHERE company_id = p_company_id;

    DELETE FROM public.bank_reconciliation_items WHERE company_id = p_company_id;
    DELETE FROM public.bank_reconciliations WHERE company_id = p_company_id;
    DELETE FROM public.bank_statement_lines WHERE company_id = p_company_id;
    DELETE FROM public.bank_statement_imports WHERE company_id = p_company_id;
    DELETE FROM public.bank_account_transactions WHERE company_id = p_company_id;
    DELETE FROM public.cash_transfers WHERE company_id = p_company_id;
    DELETE FROM public.cash_register_shifts WHERE company_id = p_company_id;
    DELETE FROM public.cash_register_users WHERE company_id = p_company_id;
    DELETE FROM public.cash_registers WHERE company_id = p_company_id;
    DELETE FROM public.bank_accounts WHERE company_id = p_company_id;

    DELETE FROM public.returns WHERE company_id = p_company_id;
    DELETE FROM public.notes WHERE company_id = p_company_id;
    DELETE FROM public.delivery_notes WHERE company_id = p_company_id;
    DELETE FROM public.goods_receipts WHERE company_id = p_company_id;
    DELETE FROM public.invoices WHERE company_id = p_company_id;
    DELETE FROM public.expenses WHERE company_id = p_company_id;
    DELETE FROM public.sales_orders WHERE company_id = p_company_id;
    DELETE FROM public.sales_quotations WHERE company_id = p_company_id;
    DELETE FROM public.purchase_orders WHERE company_id = p_company_id;
    DELETE FROM public.rfq_quote_items WHERE company_id = p_company_id;
    DELETE FROM public.rfq_quotes WHERE company_id = p_company_id;
    DELETE FROM public.rfq_items WHERE company_id = p_company_id;
    DELETE FROM public.rfqs WHERE company_id = p_company_id;
    DELETE FROM public.purchase_request_items WHERE company_id = p_company_id;
    DELETE FROM public.purchase_requests WHERE company_id = p_company_id;

    DELETE FROM public.stock_adjustments WHERE company_id = p_company_id;
    DELETE FROM public.stock_transfers WHERE company_id = p_company_id;
    DELETE FROM public.stock_reservations WHERE company_id = p_company_id;
    DELETE FROM public.stock_movements WHERE company_id = p_company_id;

    DELETE FROM public.asset_disposals WHERE company_id = p_company_id;
    DELETE FROM public.asset_maintenance WHERE company_id = p_company_id;
    DELETE FROM public.asset_depreciations WHERE company_id = p_company_id;
    DELETE FROM public.fixed_assets WHERE company_id = p_company_id;
    DELETE FROM public.asset_categories WHERE company_id = p_company_id;

    DELETE FROM public.budget_period_allocations WHERE company_id = p_company_id;
    DELETE FROM public.budget_scenarios WHERE company_id = p_company_id;
    DELETE FROM public.budget_items WHERE company_id = p_company_id;
    DELETE FROM public.budgets WHERE company_id = p_company_id;

    DELETE FROM public.crm_activities WHERE company_id = p_company_id;
    DELETE FROM public.sales_opportunities WHERE company_id = p_company_id;
    DELETE FROM public.leads WHERE company_id = p_company_id;
    DELETE FROM public.opportunity_stages WHERE company_id = p_company_id;
    DELETE FROM public.customer_segment_memberships WHERE company_id = p_company_id;
    DELETE FROM public.customer_segments WHERE company_id = p_company_id;

    DELETE FROM public.payroll_item_details WHERE company_id = p_company_id;
    DELETE FROM public.payroll_items WHERE company_id = p_company_id;
    DELETE FROM public.advance_installments WHERE advance_id IN (SELECT id FROM public.employee_advances WHERE company_id = p_company_id);
    DELETE FROM public.employee_advances WHERE company_id = p_company_id;
    DELETE FROM public.payroll_runs WHERE company_id = p_company_id;
    DELETE FROM public.custody_transactions WHERE company_id = p_company_id;
    DELETE FROM public.custodies WHERE company_id = p_company_id;
    DELETE FROM public.custody_types WHERE company_id = p_company_id;
    DELETE FROM public.leave_requests WHERE company_id = p_company_id;
    DELETE FROM public.leave_balances WHERE company_id = p_company_id;
    DELETE FROM public.leave_types WHERE company_id = p_company_id;
    DELETE FROM public.attendance WHERE company_id = p_company_id;

    DELETE FROM public.custom_approval_requests WHERE company_id = p_company_id;
    DELETE FROM public.approval_decisions WHERE company_id = p_company_id;
    DELETE FROM public.approval_request_steps WHERE company_id = p_company_id;
    DELETE FROM public.approval_requests WHERE company_id = p_company_id;
    DELETE FROM public.approval_workflow_conditions WHERE company_id = p_company_id;
    DELETE FROM public.approval_workflow_steps WHERE company_id = p_company_id;
    DELETE FROM public.approval_workflows WHERE company_id = p_company_id;
    DELETE FROM public.approval_delegations WHERE company_id = p_company_id;

    DELETE FROM public.company_account_mappings WHERE company_id = p_company_id;
    DELETE FROM public.journal_entries WHERE company_id = p_company_id;

    DELETE FROM public.product_batches WHERE company_id = p_company_id;
    DELETE FROM public.product_price_history WHERE company_id = p_company_id;
    DELETE FROM public.products WHERE company_id = p_company_id;
    DELETE FROM public.customers WHERE company_id = p_company_id;
    DELETE FROM public.suppliers WHERE company_id = p_company_id;
    DELETE FROM public.cost_centers WHERE company_id = p_company_id;
    DELETE FROM public.chart_of_accounts WHERE company_id = p_company_id;

    DELETE FROM public.employees WHERE company_id = p_company_id;
    DELETE FROM public.job_titles WHERE company_id = p_company_id;
    DELETE FROM public.departments WHERE company_id = p_company_id;
    DELETE FROM public.warehouses WHERE company_id = p_company_id;
    DELETE FROM public.branches WHERE company_id = p_company_id;
    DELETE FROM public.units WHERE company_id = p_company_id;
    DELETE FROM public.tax_rates WHERE company_id = p_company_id;
    DELETE FROM public.accounting_periods WHERE company_id = p_company_id;
    DELETE FROM public.fiscal_years WHERE company_id = p_company_id;

    -- حذف سجل التدقيق المتولّد ثم حذف الشركة نفسها
    DELETE FROM public.audit_logs WHERE company_id = p_company_id;
    DELETE FROM public.companies WHERE id = p_company_id;

    RETURN true;
END;
$$;