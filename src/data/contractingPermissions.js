// data/contractingPermissions.js
module.exports = [
  // المشاريع والهيكل العام
  { code: 'projects.view',             name: 'عرض المشاريع والمقاولات',              module: 'projects_contracting' },
  { code: 'projects.manage',           name: 'إنشاء وتعديل المشاريع والمراحل والـ BOQ', module: 'projects_contracting' },
  { code: 'projects.boq.manage',       name: 'إدارة جداول الكميات والمقايسات BOQ',    module: 'projects_contracting' },
  { code: 'projects.progress.log',     name: 'تسجيل تقارير الإنجاز الميدانية',       module: 'projects_contracting' },
  { code: 'projects.close',            name: 'إغلاق وأرشفة المشاريع',                module: 'projects_contracting' },
  { code: 'projects.delete',           name: 'حذف المشاريع المسودة',                 module: 'projects_contracting' },

  // أوامر التغيير والميزانية
  { code: 'projects.variation_orders', name: 'إنشاء وإدارة أوامر التغيير',           module: 'projects_contracting' },
  { code: 'projects.vo.approve',       name: 'اعتماد أوامر التغيير وتعديل العقد',    module: 'projects_contracting' },

  // مستخلصات العملاء
  { code: 'projects.claims.manage',    name: 'إنشاء وتعديل مستخلصات العملاء',        module: 'projects_contracting' },
  { code: 'projects.claims.approve',   name: 'اعتماد مستخلصات العملاء',              module: 'projects_contracting' },
  { code: 'projects.claims.post',      name: 'ترحيل المستخلص وإصدار الفاتورة والقيد', module: 'projects_contracting' },

  // مقاولي الباطن ومستخلصاتهم
  { code: 'projects.subcontractors',   name: 'إدارة مقاولي الباطن وعقودهم',           module: 'projects_contracting' },
  { code: 'projects.sub_bills.manage', name: 'إنشاء مستخلصات مقاولي الباطن',         module: 'projects_contracting' },
  { code: 'projects.sub_bills.post',   name: 'اعتماد وترحيل مستخلصات مقاولي الباطن', module: 'projects_contracting' },

  // مواد المواقع والعهد
  { code: 'projects.materials.issue',  name: 'صرف وإرجاع مواد المواقع',               module: 'projects_contracting' },
  { code: 'projects.budget.override',  name: 'تجاوز حد ميزانية المشروع',             module: 'projects_contracting' },
];