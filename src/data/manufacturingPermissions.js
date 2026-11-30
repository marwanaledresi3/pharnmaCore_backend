// data/manufacturingPermissions.js
module.exports = [
  { code: 'manufacturing.view',                name: 'عرض وحدة التصنيع',           module: 'manufacturing' },
  { code: 'manufacturing.work_centers.manage', name: 'إدارة مراكز العمل والآلات',  module: 'manufacturing' },
  { code: 'manufacturing.bom.manage',          name: 'إدارة قوائم المواد BOM',     module: 'manufacturing' },
  { code: 'manufacturing.bom.approve',         name: 'اعتماد قوائم المواد BOM',    module: 'manufacturing' },
  { code: 'manufacturing.orders.manage',       name: 'إنشاء وتعديل أوامر الإنتاج', module: 'manufacturing' },
  { code: 'manufacturing.orders.approve',      name: 'اعتماد أوامر الإنتاج',       module: 'manufacturing' },
  { code: 'manufacturing.consume_issue',       name: 'صرف وإرجاع المواد الخام',    module: 'manufacturing' },
  { code: 'manufacturing.receive_output',      name: 'توريد المنتج التام والهالك', module: 'manufacturing' },
  { code: 'manufacturing.qc.manage',           name: 'إدارة فحوصات الجودة QC',     module: 'manufacturing' },
];