// data/defaultSettings-multiIndustry.js
/**
 * إعدادات المنصة متعددة الأنشطة + التحكم الإداري + تجربة المستخدم (Phase 1 & Multi-Industry)
 * تُدمج في data/defaultSettings.js عبر: ...require('./defaultSettings-multiIndustry')
 */
module.exports = [
  // ═════════════════════════════════════════════════════════════════════════
  // 1) إدارة الأنشطة والوحدات (Modules & Industry Control)
  // ═════════════════════════════════════════════════════════════════════════
  { key: 'modules_allow_self_toggle',         value: true },   // السماح لمدير الشركة (بصلاحية modules.manage) بتفعيل/تعطيل الوحدات
  { key: 'modules_auto_enable_dependencies',  value: true },   // تفعيل الوحدات المطلوبة تلقائياً عند تفعيل وحدة تعتمد عليها
  { key: 'modules_hide_disabled_in_sidebar',  value: true },   // إخفاء الوحدات المعطلة من القائمة الجانبية
  { key: 'modules_show_marketplace_cards',    value: true },   // إظهار بطاقات الوحدات المتاحة للتفعيل في صفحة إدارة الوحدات
  { key: 'modules_require_reason_on_disable', value: true },   // طلب سبب عند تعطيل وحدة تشغيلية نشطة
  { key: 'modules_auto_redirect_primary_kpi', value: true },   // توجيه لوحة البداية تلقائياً حسب النشاط الرئيسي للشركة

  // ═════════════════════════════════════════════════════════════════════════
  // 2) تجربة المستخدم والواجهة الممتعة (UX, Theme & Productivity)
  // ═════════════════════════════════════════════════════════════════════════
  { key: 'ui_theme_mode',                     value: 'system' },  // light | dark | system
  { key: 'ui_brand_primary_color',            value: '#1D4ED8' }, // لون الهوية الرئيسي في الواجهة وPDF
  { key: 'ui_brand_accent_color',             value: '#0EA5E9' },
  { key: 'ui_sidebar_collapsed_default',      value: false },
  { key: 'ui_table_density',                  value: 'comfortable' }, // compact | comfortable | spacious
  { key: 'ui_default_page_size',              value: 20 },
  { key: 'ui_enable_command_palette',         value: true },   // شريط الأوامر والبحث السريع (Ctrl+K)
  { key: 'ui_enable_keyboard_shortcuts',      value: true },   // اختصارات لوحة المفاتيح السريعة (F2 فاتورة، Alt+N جديد...)
  { key: 'ui_enable_sound_feedback',          value: false },  // أصوات لطيفة عند قراءة باركود أو نجاح عملية
  { key: 'ui_show_onboarding_checklist',      value: true },   // قائمة خطوات الإعداد الأولى للشركة الجديدة
  { key: 'ui_show_inline_accounting_hints',   value: true },   // إظهار أثر القيد المتوقع للمستخدم قبل الترحيل
  { key: 'ui_dashboard_auto_refresh_sec',     value: 60 },     // تحديث لوحة المؤشرات تلقائياً (0 = معطّل)
  { key: 'ui_use_arabic_indic_digits',        value: false },  // false = 123 | true = ١٢٣
  { key: 'ui_allow_user_personal_overrides',  value: true },   // السماح لكل مستخدم بتخصيص ثيمه ولغته واختصاراته

  // ═════════════════════════════════════════════════════════════════════════
  // 3) الحوكمة والرقابة المالية ومراكز التكلفة (Governance & Cost Centers)
  // ═════════════════════════════════════════════════════════════════════════
  { key: 'accounting_cost_center_enabled',              value: true },
  { key: 'accounting_cost_center_required_on_expenses', value: false }, // إلزام اختيار مركز تكلفة عند تسجيل مصروف
  { key: 'accounting_cost_center_required_on_pl',       value: false }, // إلزام مركز تكلفة في قيود الإيرادات والمصروفات
  { key: 'accounting_block_posting_closed_period',      value: true },  // منع الترحيل في الفترات المحاسبية المقفلة
  { key: 'accounting_auto_create_fiscal_year',          value: true },  // إنشاء السنة المالية بـ 12 فترة تلقائياً
  { key: 'accounting_retained_earnings_account_code',   value: '3200' },
  { key: 'governance_notify_owner_sensitive_actions',   value: true },  // تنبيه المالك عند حذف/إلغاء ترحيل/تغيير صلاحيات/تعطيل وحدة
  { key: 'governance_require_cancel_reason',            value: true },  // إلزام إدخال سبب عند إلغاء أي مستند معتمد
  { key: 'governance_audit_retention_days',             value: 365 },

  // ═════════════════════════════════════════════════════════════════════════
  // 4) التنبيهات الذكية الاستباقية (Smart Alerts)
  // ═════════════════════════════════════════════════════════════════════════
  { key: 'alerts_budget_warning_percent',     value: 85 },     // تحذير عند وصول تكاليف المشروع/المركز لـ 85% من الميزانية
  { key: 'alerts_contract_expiry_days',       value: 30 },     // تنبيه قبل انتهاء عقود الخدمات/المقاولين
  { key: 'alerts_billing_due_days_ahead',     value: 3 },      // تذكير قبل موعد استحقاق الفاتورة الدورية
  { key: 'alerts_production_delay_hours',     value: 24 },     // تنبيه تأخر أوامر الإنتاج
  { key: 'alerts_retention_release_days',     value: 7 },      // تذكير بقرب موعد فك محجوز الضمان

  // ═════════════════════════════════════════════════════════════════════════
  // 5) إعدادات الأداء والتجربة التشغيلية للمنتجات والمخزون
  // ═════════════════════════════════════════════════════════════════════════
  { key: 'products_default_item_type',        value: 'stockable' }, // stockable | service | raw_material | finished_good
  { key: 'products_allow_services_catalog',   value: true },
  { key: 'products_require_expiry_by_default',value: false },  // يحدده النشاط (true للصيدليات، false للتجارة العامة/الصناعة)

  // ═════════════════════════════════════════════════════════════════════════
  // 6) إعدادات الوحدات المتخصصة (تعمل عند تفعيل الوحدة)
  // ═════════════════════════════════════════════════════════════════════════
  // 6أ) التصنيع (Manufacturing)
  { key: 'mfg_auto_populate_bom_materials',     value: true },
  { key: 'mfg_auto_reserve_on_release',         value: true },
  { key: 'mfg_allow_over_consumption',          value: false },
  { key: 'mfg_over_consumption_tolerance_pct',  value: 5 },
  { key: 'mfg_require_qc_before_fg_receipt',    value: false },
  { key: 'mfg_auto_update_product_cost',        value: true },
  { key: 'mfg_wip_account_code',                value: '1135' },
  { key: 'mfg_overhead_offset_account_code',    value: '5122' },
  { key: 'mfg_scrap_account_code',              value: '5125' },

  // 6ب) المقاولات والمشاريع (Projects & Contracting)
  { key: 'prj_auto_create_cost_center',         value: true },
  { key: 'prj_default_retention_percent',       value: 10 },
  { key: 'prj_default_advance_percent',         value: 0 },
  { key: 'prj_require_boq_for_claims',          value: true },
  { key: 'prj_prevent_claim_over_boq',          value: true },
  { key: 'prj_require_approval_for_claims',     value: true },
  { key: 'prj_require_approval_for_vo',         value: true },
  { key: 'prj_budget_strict_mode',              value: false }, // true = منع تجاوز الميزانية بدون صلاحية override

  // 6ج) الخدمات وعقود العملاء (Services)
  { key: 'srv_auto_create_cost_center',         value: true },
  { key: 'srv_auto_generate_billing_schedule',  value: true },
  { key: 'srv_auto_post_due_billings',          value: false },
  { key: 'srv_require_timesheet_approval',      value: true },
  { key: 'srv_default_sla_response_hours',      value: 4 },
  { key: 'srv_default_sla_resolution_hours',    value: 24 },
  { key: 'srv_allow_customer_rating',           value: true },
];