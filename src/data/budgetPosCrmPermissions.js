// data/budgetPosCrmPermissions.js

/**
 * Permissions موحدة لوحدات:
 * - CRM
 * - Budgeting
 * - POS
 *
 * ملاحظة:
 * هذه الأكواد تُستخدم مع authorize('...') في routes.
 */

module.exports = [
  // ═══════════════════════════════════════════════════════════════
  // CRM
  // ═══════════════════════════════════════════════════════════════
  {
    code: 'crm.view',
    name: 'عرض وحدة CRM',
    module: 'crm',
  },
  {
    code: 'crm.manage',
    name: 'إدارة وحدة CRM',
    module: 'crm',
  },

  // Leads
  {
    code: 'crm.leads.view',
    name: 'عرض العملاء المحتملين',
    module: 'crm',
  },
  {
    code: 'crm.leads.manage',
    name: 'إدارة العملاء المحتملين',
    module: 'crm',
  },
  {
    code: 'crm.leads.create',
    name: 'إنشاء عميل محتمل',
    module: 'crm',
  },
  {
    code: 'crm.leads.update',
    name: 'تعديل عميل محتمل',
    module: 'crm',
  },
  {
    code: 'crm.leads.delete',
    name: 'حذف عميل محتمل',
    module: 'crm',
  },
  {
    code: 'crm.leads.assign',
    name: 'إسناد العملاء المحتملين',
    module: 'crm',
  },
  {
    code: 'crm.leads.convert',
    name: 'تحويل عميل محتمل إلى عميل',
    module: 'crm',
  },

  // Opportunities
  {
    code: 'crm.opportunities.view',
    name: 'عرض الفرص البيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.manage',
    name: 'إدارة الفرص البيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.create',
    name: 'إنشاء فرصة بيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.update',
    name: 'تعديل فرصة بيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.delete',
    name: 'حذف فرصة بيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.change_stage',
    name: 'تغيير مرحلة الفرصة البيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.close',
    name: 'إغلاق الفرص البيعية',
    module: 'crm',
  },
  {
    code: 'crm.opportunities.convert',
    name: 'تحويل فرصة بيعية إلى أمر بيع',
    module: 'crm',
  },

  // Activities
  {
    code: 'crm.activities.view',
    name: 'عرض أنشطة CRM',
    module: 'crm',
  },
  {
    code: 'crm.activities.manage',
    name: 'إدارة أنشطة CRM',
    module: 'crm',
  },
  {
    code: 'crm.activities.create',
    name: 'إنشاء نشاط CRM',
    module: 'crm',
  },
  {
    code: 'crm.activities.update',
    name: 'تعديل نشاط CRM',
    module: 'crm',
  },
  {
    code: 'crm.activities.complete',
    name: 'إكمال نشاط CRM',
    module: 'crm',
  },
  {
    code: 'crm.activities.delete',
    name: 'حذف نشاط CRM',
    module: 'crm',
  },

  // Pipeline Stages
  {
    code: 'crm.stages.view',
    name: 'عرض مراحل خط الأنابيب',
    module: 'crm',
  },
  {
    code: 'crm.stages.manage',
    name: 'إدارة مراحل خط الأنابيب',
    module: 'crm',
  },

  // CRM Reports
  {
    code: 'crm.reports.view',
    name: 'عرض تقارير CRM',
    module: 'crm',
  },

  // ═══════════════════════════════════════════════════════════════
  // Budgeting
  // ═══════════════════════════════════════════════════════════════
  {
    code: 'budgeting.view',
    name: 'عرض الميزانيات',
    module: 'budgeting',
  },
  {
    code: 'budgeting.manage',
    name: 'إدارة الميزانيات',
    module: 'budgeting',
  },
  {
    code: 'budgeting.create',
    name: 'إنشاء ميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.update',
    name: 'تعديل ميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.delete',
    name: 'حذف ميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.submit',
    name: 'إرسال الميزانية للاعتماد',
    module: 'budgeting',
  },
  {
    code: 'budgeting.approve',
    name: 'اعتماد الميزانيات',
    module: 'budgeting',
  },
  {
    code: 'budgeting.reject',
    name: 'رفض الميزانيات',
    module: 'budgeting',
  },
  {
    code: 'budgeting.activate',
    name: 'تفعيل الميزانيات',
    module: 'budgeting',
  },
  {
    code: 'budgeting.close',
    name: 'إغلاق الميزانيات',
    module: 'budgeting',
  },

  // Budget Items
  {
    code: 'budgeting.items.view',
    name: 'عرض بنود الميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.items.manage',
    name: 'إدارة بنود الميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.items.create',
    name: 'إنشاء بند ميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.items.update',
    name: 'تعديل بند ميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.items.delete',
    name: 'حذف بند ميزانية',
    module: 'budgeting',
  },

  // Budget Allocations
  {
    code: 'budgeting.allocations.view',
    name: 'عرض توزيع الميزانية',
    module: 'budgeting',
  },
  {
    code: 'budgeting.allocations.manage',
    name: 'إدارة توزيع الميزانية',
    module: 'budgeting',
  },

  // Budget Reports
  {
    code: 'budgeting.reports.view',
    name: 'عرض تقارير الميزانيات',
    module: 'budgeting',
  },
  {
    code: 'budgeting.variance.view',
    name: 'عرض انحرافات الميزانية',
    module: 'budgeting',
  },

  // ═══════════════════════════════════════════════════════════════
  // POS
  // ═══════════════════════════════════════════════════════════════
  {
    code: 'pos.view',
    name: 'عرض نقاط البيع',
    module: 'pos',
  },
  {
    code: 'pos.operate',
    name: 'تشغيل نقاط البيع',
    module: 'pos',
  },
  {
    code: 'pos.manage',
    name: 'إدارة نقاط البيع',
    module: 'pos',
  },

  // Sessions
  {
    code: 'pos.sessions.view',
    name: 'عرض جلسات نقاط البيع',
    module: 'pos',
  },
  {
    code: 'pos.sessions.open',
    name: 'فتح جلسة نقاط بيع',
    module: 'pos',
  },
  {
    code: 'pos.sessions.close',
    name: 'إغلاق جلسة نقاط بيع',
    module: 'pos',
  },
  {
    code: 'pos.sessions.manage',
    name: 'إدارة جلسات نقاط البيع',
    module: 'pos',
  },
  {
    code: 'pos.manage_sessions',
    name: 'إدارة جلسات نقاط البيع - توافق',
    module: 'pos',
  },
  {
    code: 'pos.sessions.approve_close',
    name: 'اعتماد إغلاق جلسة نقاط بيع',
    module: 'pos',
  },

  // Transactions
  {
    code: 'pos.transactions.view',
    name: 'عرض معاملات نقاط البيع',
    module: 'pos',
  },
  {
    code: 'pos.transactions.create',
    name: 'إنشاء معاملة نقاط بيع',
    module: 'pos',
  },
  {
    code: 'pos.transactions.void',
    name: 'إلغاء معاملة نقاط بيع',
    module: 'pos',
  },
  {
    code: 'pos.void_transaction',
    name: 'إلغاء معاملة نقاط بيع - توافق',
    module: 'pos',
  },
  {
    code: 'pos.transactions.refund',
    name: 'استرجاع معاملة نقاط بيع',
    module: 'pos',
  },
  {
    code: 'pos.refund',
    name: 'مرتجعات نقاط البيع - توافق',
    module: 'pos',
  },

  // Drawer
  {
    code: 'pos.drawer.view',
    name: 'عرض حركات الدرج النقدي',
    module: 'pos',
  },
  {
    code: 'pos.drawer.manage',
    name: 'إدارة حركات الدرج النقدي',
    module: 'pos',
  },
  {
    code: 'pos.drawer.cash_in',
    name: 'إيداع نقدي في الدرج',
    module: 'pos',
  },
  {
    code: 'pos.drawer.cash_out',
    name: 'سحب نقدي من الدرج',
    module: 'pos',
  },

  // Promotions
  {
    code: 'pos.promotions.view',
    name: 'عرض عروض نقاط البيع',
    module: 'pos',
  },
  {
    code: 'pos.promotions.manage',
    name: 'إدارة عروض نقاط البيع',
    module: 'pos',
  },

  // POS Reports
  {
    code: 'pos.reports.view',
    name: 'عرض تقارير نقاط البيع',
    module: 'pos',
  },
];