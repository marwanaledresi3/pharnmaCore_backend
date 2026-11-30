// data/reportingPermissions.js
module.exports = [
  { code: 'reports.financial.view',     name: 'عرض ميزان المراجعة وقائمة الدخل',     module: 'accounting' },
  { code: 'reports.cost_centers.view',  name: 'عرض تقارير أرباح مراكز التكلفة',      module: 'cost_centers' },
  { code: 'reports.aging.view',         name: 'عرض تقارير أعمار الذمم',              module: 'accounting' },
  { code: 'reports.inventory.view',     name: 'عرض تقارير تقييم المخزون والصلاحية',   module: 'inventory' },
  { code: 'reports.manufacturing.view', name: 'عرض تقارير تكاليف وانحرافات التصنيع',  module: 'manufacturing' },
  { code: 'reports.projects.view',      name: 'عرض تقارير ربحية المشاريع والميزانية', module: 'projects_contracting' },
  { code: 'reports.services.view',      name: 'عرض تقارير ربحية عقود الخدمات',       module: 'services' },
];