/**
 * ═══════════════════════════════════════════════════════════════════════════
 * SETTINGS SCHEMA
 * ═══════════════════════════════════════════════════════════════════════════
 * تعريف نوع كل مفتاح + قواعد التحقق
 * ⚠️ أي مفتاح جديد يجب إضافته هنا
 * ═══════════════════════════════════════════════════════════════════════════
 */
const SETTINGS_SCHEMA = {
  // ── General ──
  timezone: { type: 'string', required: true },
  date_format: { type: 'string', enum: ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'] },
  fiscal_year_start: { type: 'string', pattern: /^\d{2}-\d{2}$/ },

  // ── Invoicing ──
  invoice_prefix: { type: 'string', maxLength: 10 },
  invoice_next_number: { type: 'number', min: 1 },
  invoice_show_logo: { type: 'boolean' },
  invoice_show_tax_number: { type: 'boolean' },
  invoice_show_barcode: { type: 'boolean' },
  invoice_show_signature: { type: 'boolean' },
  invoice_footer: { type: 'string', maxLength: 500 },
  invoice_terms: { type: 'string', maxLength: 2000 },
  invoice_due_days: { type: 'number', min: 0, max: 365 },
  invoice_template: { type: 'string', enum: ['standard', 'modern', 'minimal'] },
  invoice_currency_display: { type: 'string', enum: ['symbol', 'code', 'both'] },

  // ── Numbering ──
  numbering_purchase_order_prefix: { type: 'string', maxLength: 10 },
  numbering_sales_order_prefix: { type: 'string', maxLength: 10 },
  numbering_payment_receipt_prefix: { type: 'string', maxLength: 10 },
  numbering_payment_voucher_prefix: { type: 'string', maxLength: 10 },
  numbering_expense_prefix: { type: 'string', maxLength: 10 },
  numbering_return_prefix: { type: 'string', maxLength: 10 },
  numbering_journal_prefix: { type: 'string', maxLength: 10 },
  numbering_padding: { type: 'number', min: 1, max: 10 },
  numbering_reset_yearly: { type: 'boolean' },

  numbering_cash_transfer_prefix: { type: 'string', maxLength: 10 },
  numbering_cash_shift_prefix: { type: 'string', maxLength: 10 },
  numbering_bank_transaction_prefix: { type: 'string', maxLength: 10 },
  numbering_cheque_prefix: { type: 'string', maxLength: 10 },
  numbering_bank_statement_import_prefix: { type: 'string', maxLength: 10 },
  numbering_bank_reconciliation_prefix: { type: 'string', maxLength: 10 },

  // ── Inventory ──
  inventory_method: { type: 'string', enum: ['fifo', 'lifo', 'average'] },
  inventory_allow_negative: { type: 'boolean' },
  inventory_low_stock_threshold: { type: 'number', min: 0 },
  inventory_expiry_notify_days: { type: 'number', min: 0, max: 365 },
  inventory_expiry_warning_days: { type: 'number', min: 0, max: 365 },
  inventory_require_batch_on_sale: { type: 'boolean' },
  inventory_auto_reserve_on_approve: { type: 'boolean' },
  inventory_show_expired_in_sale: { type: 'boolean' },

  // ── Tax ──
  tax_default_rate: { type: 'number', min: 0, max: 100 },
  tax_inclusive_pricing: { type: 'boolean' },
  tax_calculation_method: { type: 'string', enum: ['line', 'invoice'] },
  tax_show_on_invoice: { type: 'boolean' },

  // ── Notifications ──
  notify_new_order: { type: 'boolean' },
  notify_payment_received: { type: 'boolean' },
  notify_low_stock: { type: 'boolean' },
  notify_expiry: { type: 'boolean' },
  notify_daily_summary: { type: 'boolean' },
  notify_weekly_report: { type: 'boolean' },
  notify_channel_email: { type: 'boolean' },
  notify_channel_sms: { type: 'boolean' },
  notify_channel_whatsapp: { type: 'boolean' },

  // ── PDF ──
  pdf_paper_size: { type: 'string', enum: ['A4', 'A5', 'Letter'] },
  pdf_orientation: { type: 'string', enum: ['portrait', 'landscape'] },
  pdf_font: { type: 'string', maxLength: 50 },
  pdf_font_size: { type: 'number', min: 6, max: 24 },
  pdf_show_watermark: { type: 'boolean' },
  pdf_watermark_text: { type: 'string', maxLength: 100 },
  pdf_show_page_numbers: { type: 'boolean' },
  pdf_header_text: { type: 'string', maxLength: 500 },

  // ── Locale ──
  locale_language: { type: 'string', enum: ['ar', 'en'] },
  locale_number_format: { type: 'string', maxLength: 30 },
  locale_decimal_places: { type: 'number', min: 0, max: 6 },
  locale_currency_position: { type: 'string', enum: ['prefix', 'suffix'] },
  locale_week_start_day: { type: 'string', enum: ['saturday', 'sunday', 'monday'] },
  locale_calendar: { type: 'string', enum: ['gregorian', 'hijri'] },

  // ── Payments ──
  payment_allow_partial: { type: 'boolean' },
  payment_allow_overpayment: { type: 'boolean' },
  payment_default_terms_days: { type: 'number', min: 0, max: 365 },
  payment_auto_apply_credit: { type: 'boolean' },
  payment_cash_account_id: { type: 'uuid', nullable: true },
  payment_bank_account_id: { type: 'uuid', nullable: true },

  // ── Partners ──
  partners_customer_default_terms: { type: 'number', min: 0, max: 365 },
  partners_supplier_default_terms: { type: 'number', min: 0, max: 365 },
  partners_customer_credit_check: { type: 'boolean' },
  partners_require_tax_number: { type: 'boolean' },

  // ── Security ──
  security_password_min_length: { type: 'number', min: 6, max: 128 },
  security_password_require_upper: { type: 'boolean' },
  security_password_require_number: { type: 'boolean' },
  security_session_timeout_minutes: { type: 'number', min: 5, max: 10080 },
  security_max_login_attempts: { type: 'number', min: 1, max: 100 },
  security_require_2fa: { type: 'boolean' },

  // ── Accounting ──
  accounting_auto_post_journal: { type: 'boolean' },
  accounting_allow_manual_journal: { type: 'boolean' },
  accounting_require_approval: { type: 'boolean' },
  accounting_rounding_method: { type: 'string', enum: ['nearest', 'up', 'down'] },
  accounting_cost_center_enabled: { type: 'boolean' },

  // ── B2B ──
  b2b_enabled: { type: 'boolean' },
  b2b_auto_approve_connections: { type: 'boolean' },
  b2b_portal_show_prices: { type: 'boolean' },
  b2b_portal_show_invoices: { type: 'boolean' },

  // ═══════════════════════════════════════════════════════════════════════════
  // ⬇️ HR — جديد
  // ═══════════════════════════════════════════════════════════════════════════
  // ── HR — عام ──
  hr_enabled: { type: 'boolean' },
  hr_employee_number_prefix: { type: 'string', maxLength: 10 },
  hr_employee_number_padding: { type: 'number', min: 1, max: 10 },

  // ── HR — دوام العمل ──
  hr_work_start_time: { type: 'string', pattern: /^\d{2}:\d{2}$/ },
  hr_work_end_time: { type: 'string', pattern: /^\d{2}:\d{2}$/ },
  hr_standard_work_hours: { type: 'number', min: 1, max: 24 },
  hr_work_days_per_week: { type: 'number', min: 1, max: 7 },
  hr_weekend_days: { type: 'array', itemType: 'string' },
  hr_late_grace_minutes: { type: 'number', min: 0, max: 120 },
  hr_overtime_rate: { type: 'number', min: 1, max: 5 },

  // ── HR — الحضور ──
  hr_attendance_auto_absent: { type: 'boolean' },
  hr_attendance_auto_absent_time: { type: 'string', pattern: /^\d{2}:\d{2}$/ },
  hr_attendance_allow_remote: { type: 'boolean' },
  hr_attendance_require_location: { type: 'boolean' },
  hr_attendance_require_photo: { type: 'boolean' },

  // ── HR — الإجازات ──
  hr_leave_default_annual_days: { type: 'number', min: 0, max: 365 },
  hr_leave_max_consecutive_days: { type: 'number', min: 0, max: 365 },
  hr_leave_min_notice_days: { type: 'number', min: 0, max: 90 },
  hr_leave_require_attachment: { type: 'boolean' },
  hr_leave_allow_overlap: { type: 'boolean' },
  hr_leave_auto_approve_sick: { type: 'boolean' },
  hr_leave_max_pending_requests: { type: 'number', min: 0, max: 100 },

  // ── HR — الرواتب ──
  hr_payroll_number_prefix: { type: 'string', maxLength: 10 },
  hr_payroll_number_padding: { type: 'number', min: 1, max: 10 },
  hr_payroll_payment_day: { type: 'number', min: 1, max: 28 },
  hr_payroll_auto_calculate: { type: 'boolean' },
  hr_payroll_auto_post_journal: { type: 'boolean' },
  hr_payroll_round_method: { type: 'string', enum: ['nearest', 'up', 'down'] },
  hr_payroll_decimal_places: { type: 'number', min: 0, max: 6 },

  // ── HR — التأمينات الاجتماعية ──
  hr_social_insurance_enabled: { type: 'boolean' },
  hr_social_employee_rate: { type: 'number', min: 0, max: 100 },
  hr_social_employer_rate: { type: 'number', min: 0, max: 100 },
  hr_social_base: { type: 'string', enum: ['basic', 'gross'] },
  hr_social_min_base: { type: 'number', min: 0 },
  hr_social_max_base: { type: 'number', min: 0 },

  // ── HR — ضريبة الدخل ──
  hr_tax_enabled: { type: 'boolean' },
  hr_tax_exemption_threshold: { type: 'number', min: 0 },
  hr_tax_rate: { type: 'number', min: 0, max: 100 },
  hr_tax_brackets: { type: 'array', itemType: 'object' },

  // ── HR — البدلات ──
  hr_default_housing_allowance: { type: 'number', min: 0 },
  hr_default_transport_allowance: { type: 'number', min: 0 },
  hr_default_other_allowances: { type: 'number', min: 0 },

  // ── HR — الإشعارات ──
  hr_notify_leave_request: { type: 'boolean' },
  hr_notify_leave_approved: { type: 'boolean' },
  hr_notify_payroll_ready: { type: 'boolean' },
  hr_notify_attendance_missing: { type: 'boolean' },
  hr_notify_contract_expiry: { type: 'boolean' },
  hr_contract_expiry_notify_days: { type: 'number', min: 0, max: 365 },

  // ── HR — الترقيم ──
  numbering_employee_prefix: { type: 'string', maxLength: 10 },
  numbering_payroll_prefix: { type: 'string', maxLength: 10 },
  numbering_leave_request_prefix: { type: 'string', maxLength: 10 },
  numbering_attendance_prefix: { type: 'string', maxLength: 10 },

  // ── HR — إعادة تعيين أرصدة الإجازات ──
  hr_leave_balance_auto_reset: { type: 'boolean' },
  hr_leave_balance_reset_month: { type: 'number', min: 1, max: 12 },
  hr_leave_balance_reset_day: { type: 'number', min: 1, max: 28 },
  hr_leave_balance_reset_hour: { type: 'number', min: 0, max: 23 },
  hr_leave_balance_carry_over: { type: 'boolean' },

  // ═══════════════════════════════════════════════════════════════════════════
  // HR — Reports
  // ═══════════════════════════════════════════════════════════════════════════
  hr_reports_default_format: { type: 'string', enum: ['csv', 'xlsx', 'pdf'] },
  hr_reports_include_company_header: { type: 'boolean' },
  hr_reports_include_logo: { type: 'boolean' },
  hr_reports_include_page_numbers: { type: 'boolean' },
  hr_reports_include_timestamp: { type: 'boolean' },
  hr_reports_default_period: { type: 'string', enum: ['current_month', 'last_month', 'current_year', 'custom'] },
  hr_reports_employees_scope: { type: 'string', enum: ['all', 'active', 'on_leave'] },
  hr_reports_attendance_include_weekends: { type: 'boolean' },
  hr_reports_attendance_include_absent: { type: 'boolean' },
  hr_reports_leave_include_cancelled: { type: 'boolean' },
  hr_reports_payroll_include_drafts: { type: 'boolean' },

  // ── Fixed Assets ──
  fa_asset_number_prefix: { type: 'string', maxLength: 10 },
  fa_asset_number_padding: { type: 'number', min: 1, max: 10 },
  fa_depreciation_number_prefix: { type: 'string', maxLength: 10 },
  fa_depreciation_number_padding: { type: 'number', min: 1, max: 10 },
  fa_disposal_number_prefix: { type: 'string', maxLength: 10 },
  fa_disposal_number_padding: { type: 'number', min: 1, max: 10 },
  fa_auto_post_disposal: { type: 'boolean' },

  // ── Fixed Assets ──
  fa_enabled: { type: 'boolean' },
  numbering_asset_prefix: { type: 'string', maxLength: 10 },
  numbering_asset_padding: { type: 'number', min: 1, max: 10 },
  fa_default_depreciation_method: { type: 'string', enum: ['straight_line', 'declining_balance', 'units_of_production'] },
  fa_auto_post_depreciation: { type: 'boolean' },

  approvals_enabled: { type: 'boolean' },
  numbering_approval_request_prefix: { type: 'string', maxLength: 10 },
  numbering_custom_request_prefix: { type: 'string', maxLength: 10 },

  numbering_bom_prefix: { type: 'string', maxLength: 10 },
  numbering_production_order_prefix: { type: 'string', maxLength: 10 },
  numbering_consumption_prefix: { type: 'string', maxLength: 10 },
  numbering_production_output_prefix: { type: 'string', maxLength: 10 },
  numbering_qc_prefix: { type: 'string', maxLength: 10 },

  // ── Services & Work Orders ──
  numbering_service_contract_prefix: { type: 'string', maxLength: 10 },
  numbering_work_order_prefix: { type: 'string', maxLength: 10 },

  project: 'numbering_project_prefix',
  variation_order: 'numbering_variation_order_prefix',
  progress_claim: 'numbering_progress_claim_prefix',
  sub_contract: 'numbering_sub_contract_prefix',
  sub_bill: 'numbering_sub_bill_prefix',
  project_mat_issue: 'numbering_project_mat_issue_prefix',

  modules_allow_self_toggle: { type: 'boolean' },
  modules_auto_enable_dependencies: { type: 'boolean' },
  modules_hide_disabled_in_sidebar: { type: 'boolean' },
  ui_theme_mode: { type: 'string', enum: ['light', 'dark', 'system'] },
  ui_brand_primary_color: { type: 'string', maxLength: 30 },
  ui_table_density: { type: 'string', enum: ['compact', 'comfortable', 'spacious'] },
  ui_enable_command_palette: { type: 'boolean' },
  ui_enable_keyboard_shortcuts: { type: 'boolean' },
  ui_show_inline_accounting_hints: { type: 'boolean' },
  ui_dashboard_auto_refresh_sec: { type: 'number', min: 0, max: 3600 },
  accounting_cost_center_required_on_expenses: { type: 'boolean' },
  accounting_cost_center_required_on_pl: { type: 'boolean' },
  accounting_block_posting_closed_period: { type: 'boolean' },
  governance_notify_owner_sensitive_actions: { type: 'boolean' },
  governance_require_cancel_reason: { type: 'boolean' },
  alerts_budget_warning_percent: { type: 'number', min: 1, max: 100 },
  alerts_contract_expiry_days: { type: 'number', min: 1, max: 365 },
  alerts_billing_due_days_ahead: { type: 'number', min: 0, max: 365 },

  // ── Projects Numbering (تصحيح التعريف الحالي) ──
  numbering_project_prefix: { type: 'string', maxLength: 10 },
  numbering_variation_order_prefix: { type: 'string', maxLength: 10 },
  numbering_progress_claim_prefix: { type: 'string', maxLength: 10 },
  numbering_sub_contract_prefix: { type: 'string', maxLength: 10 },
  numbering_sub_bill_prefix: { type: 'string', maxLength: 10 },
  numbering_project_mat_issue_prefix: { type: 'string', maxLength: 10 },

  // ── Business Profile & Onboarding Derived Settings ──
  business_operation_model: { type: 'string', enum: ['b2b', 'b2c', 'mixed'] },
  business_offering_type: { type: 'string', enum: ['goods', 'services', 'manufactured_goods', 'hybrid'] },
  pricing_default_policy: { type: 'string', enum: ['fixed', 'auto_markup'] },
  tax_enabled: { type: 'boolean' },
  inventory_enabled: { type: 'boolean' },
  inventory_track_batches: { type: 'boolean' },
  inventory_track_expiry: { type: 'boolean' },
  global_catalog_enabled: { type: 'boolean' },
  multi_currency_enabled: { type: 'boolean' },
  po_approval_required: { type: 'boolean' },
  mfg_mode: { type: 'string', enum: ['none', 'simple_assembly', 'full_mfg'] },
  mfg_qc_required: { type: 'boolean' },
  projects_mode: { type: 'string', enum: ['none', 'contracting_boq', 'internal_projects'] },
  projects_default_retention_pct: { type: 'number', min: 0, max: 100 },
  sales_delivery_notes_enabled: { type: 'boolean' },

    // ═══════════════════════════════════════════════════════════════
  // CRM
  // ═══════════════════════════════════════════════════════════════
  crm_enabled:                           { type: 'boolean' },
  crm_default_lead_source:               { type: 'string', enum: ['website','referral','cold_call','event','social_media','advertisement','email_campaign','partner','other'] },
  crm_lead_auto_assignment:              { type: 'boolean' },
  crm_lead_assignment_method:            { type: 'string', enum: ['round_robin','manual','territory'] },
  crm_lead_score_enabled:                { type: 'boolean' },
  crm_lead_score_hot_threshold:          { type: 'number', min: 0, max: 100 },
  crm_lead_score_warm_threshold:         { type: 'number', min: 0, max: 100 },
  crm_lead_score_cold_threshold:         { type: 'number', min: 0, max: 100 },
  crm_opportunity_auto_close_days:       { type: 'number', min: 0, max: 3650 },
  crm_activity_reminder_enabled:         { type: 'boolean' },
  crm_activity_reminder_minutes_before:  { type: 'number', min: 0, max: 1440 },
  crm_follow_up_default_days:            { type: 'number', min: 0, max: 365 },
  crm_convert_lead_auto_create_customer: { type: 'boolean' },
  crm_duplicate_detection_enabled:       { type: 'boolean' },
  crm_numbering_lead_prefix:             { type: 'string', maxLength: 10 },
  crm_numbering_opportunity_prefix:      { type: 'string', maxLength: 10 },
  crm_notify_on_new_lead:                { type: 'boolean' },
  crm_notify_on_stage_change:            { type: 'boolean' },
  crm_lost_reason_required:              { type: 'boolean' },

  // ═══════════════════════════════════════════════════════════════
  // Budgeting
  // ═══════════════════════════════════════════════════════════════
  budgeting_enabled:                     { type: 'boolean' },
  budgeting_fiscal_year_required:        { type: 'boolean' },
  budgeting_default_period_type:         { type: 'string', enum: ['annual','quarterly','monthly'] },
  budgeting_distribution_method:         { type: 'string', enum: ['equal','front_loaded','back_loaded','custom'] },
  budgeting_allow_negative_variance:     { type: 'boolean' },
  budgeting_variance_alert_threshold:    { type: 'number', min: 1, max: 100 },
  budgeting_variance_block_threshold:    { type: 'number', min: 1, max: 100 },
  budgeting_require_approval:            { type: 'boolean' },
  budgeting_copy_from_previous:          { type: 'boolean' },
  budgeting_numbering_prefix:            { type: 'string', maxLength: 10 },

  // ═══════════════════════════════════════════════════════════════
  // POS
  // ═══════════════════════════════════════════════════════════════
  pos_enabled:                           { type: 'boolean' },
  pos_require_shift:                     { type: 'boolean' },
  pos_allowed_payment_methods:           { type: 'array', itemType: 'string' },
  pos_default_payment_method:            { type: 'string', enum: ['cash','card','wallet','credit'] },
  pos_allow_mixed_payment:               { type: 'boolean' },
  pos_print_receipt_auto:                { type: 'boolean' },
  pos_allow_returns:                     { type: 'boolean' },
  pos_return_within_days:                { type: 'number', min: 0, max: 365 },
  pos_max_discount_rate:                 { type: 'number', min: 0, max: 100 },
  pos_discount_require_approval_above:   { type: 'number', min: 0, max: 100 },
  pos_numbering_prefix:                  { type: 'string', maxLength: 10 },
  pos_session_numbering_prefix:          { type: 'string', maxLength: 10 },
  pos_barcode_search_enabled:            { type: 'boolean' },
  pos_promotions_enabled:                { type: 'boolean' },
  pos_drawer_variance_tolerance:         { type: 'number', min: 0, max: 100000 },
  pos_default_warehouse_id:              { type: 'uuid', nullable: true },
  pos_block_expired_sale:                { type: 'boolean' },
  pos_allow_price_override:              { type: 'boolean' },
  pos_require_customer_on_credit:        { type: 'boolean' },
  pharma_enforce_prescription:           { type: 'boolean' },
  pharma_safety_enabled:                 { type: 'boolean' },
  pharma_interaction_block_severity:     { type: 'string', enum: ['contraindicated','major','moderate','never'] },
  pharma_interaction_require_override_reason: { type: 'boolean' },
  pharma_check_duplicate_ingredient:     { type: 'boolean' },
  pharma_check_therapeutic_duplication:  { type: 'boolean' },
  pharma_check_allergies:                { type: 'boolean' },
  pharma_check_contraindications:        { type: 'boolean' },
  pharma_warn_pregnancy:                 { type: 'boolean' },
  pharma_warn_black_box:                 { type: 'boolean' },
  pharma_require_prescription_flag:      { type: 'boolean' },
  pharma_ingredient_match_similarity:    { type: 'number', min: 0.3, max: 1 },
  pharma_auto_check_on_pos:              { type: 'boolean' },
  pharma_log_all_checks:                 { type: 'boolean' },
};
