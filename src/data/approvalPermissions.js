// data/approvalPermissions.js
module.exports = [
  { code: 'approvals.view',             name: 'عرض طلبات الموافقات',         module: 'approvals' },
  { code: 'approvals.request',          name: 'إرسال طلبات للموافقة',         module: 'approvals' },
  { code: 'approvals.decide',           name: 'اتخاذ قرار في طلبات الموافقة', module: 'approvals' },
  { code: 'approvals.delegate',         name: 'تفويض صلاحيات الموافقة',       module: 'approvals' },
  { code: 'approvals.workflows_manage', name: 'إدارة قوالب وشروط الموافقات',  module: 'approvals' },
  { code: 'approvals.reports_view',     name: 'عرض تقارير ولوحة الموافقات',   module: 'approvals' },
  { code: 'approvals.cancel', name: 'إلغاء طلبات الموافقة', module: 'approvals' },
];