// data/servicesPermissions.js
module.exports = [
  // العقود والاشتراكات
  { code: 'services.view',                name: 'عرض وحدة الخدمات والعقود',          module: 'services' },
  { code: 'services.contracts.manage',    name: 'إنشاء وتعديل عقود الخدمات',         module: 'services' },
  { code: 'services.contracts.approve',   name: 'اعتماد وتفعيل عقود الخدمات',        module: 'services' },
  { code: 'services.contracts.terminate', name: 'إنهاء أو إيقاف عقود الخدمات',       module: 'services' },
  { code: 'services.contracts.bill',      name: 'توليد وترحيل الفوترة الدورية للعقود', module: 'services' },

  // أوامر العمل والتذاكر
  { code: 'services.work_orders.manage',  name: 'إنشاء وتعديل أوامر العمل',          module: 'services' },
  { code: 'services.work_orders.assign',  name: 'إسناد أوامر العمل للفنيين',         module: 'services' },
  { code: 'services.work_orders.close',   name: 'إغلاق أوامر العمل المنجزة',         module: 'services' },
  { code: 'services.work_orders.invoice', name: 'فوترة أوامر العمل وإصدار القيد',     module: 'services' },

  // ساعات العمل وقطع الغيار ومستوى الخدمة
  { code: 'services.timesheets.log',      name: 'تسجيل ساعات العمل على أوامر العمل',  module: 'services' },
  { code: 'services.timesheets.approve',  name: 'اعتماد ورفض ساعات العمل',           module: 'services' },
  { code: 'services.materials.issue',     name: 'صرف قطع الغيار والمواد لأوامر العمل', module: 'services' },
  { code: 'services.sla.manage',          name: 'إدارة إعدادات SLA والتقييمات',      module: 'services' },
];