// data/treasuryPermissions.js
module.exports = [
  { code: 'bank_accounts.view',           name: 'عرض الحسابات البنكية',           module: 'treasury' },
  { code: 'bank_accounts.create',         name: 'إنشاء حساب بنكي',                module: 'treasury' },
  { code: 'bank_accounts.update',         name: 'تعديل حساب بنكي',                module: 'treasury' },
  { code: 'bank_accounts.deactivate',     name: 'إيقاف حساب بنكي',                module: 'treasury' },

  { code: 'cash_registers.manage',        name: 'إدارة الصناديق وأمنائها',        module: 'treasury' },
  { code: 'cash_shifts.open',             name: 'فتح وردية صندوق',                module: 'treasury' },
  { code: 'cash_shifts.close',            name: 'إغلاق وردية صندوق وتسجيل الجرد', module: 'treasury' },
  { code: 'cash_shifts.approve',          name: 'مراجعة واعتماد إغلاق الوردية',   module: 'treasury' },

  { code: 'cash_transfers.approve',       name: 'اعتماد التحويل المالي',          module: 'cash_transfers' },
  { code: 'cash_transfers.dispatch',      name: 'تأكيد إرسال التحويل',            module: 'cash_transfers' },
  { code: 'cash_transfers.confirm',       name: 'تأكيد استلام التحويل',           module: 'cash_transfers' },

  { code: 'payments.confirm',             name: 'اعتماد سند قبض أو صرف',          module: 'payments' },
  { code: 'payments.cancel',              name: 'إلغاء سند قبض أو صرف',           module: 'payments' },

  { code: 'cheques.view',                 name: 'عرض الشيكات',                    module: 'treasury' },
  { code: 'cheques.manage',               name: 'إدارة الشيكات وتحديث حالاتها',   module: 'treasury' },

  { code: 'bank_transactions.view',       name: 'عرض الحركات البنكية',            module: 'treasury' },
  { code: 'bank_transactions.create',     name: 'تسجيل إيداع/سحب/رسوم بنكية',     module: 'treasury' },
  { code: 'bank_transactions.post',       name: 'ترحيل الحركات البنكية',          module: 'treasury' },

  { code: 'bank_reconciliation.create',   name: 'استيراد كشف البنك وإنشاء تسوية', module: 'treasury' },
  { code: 'bank_reconciliation.confirm',  name: 'اعتماد التسوية البنكية',         module: 'treasury' },
  { code: 'bank_reconciliation.override', name: 'اعتماد تسوية بفرق استثنائي',     module: 'treasury' },

  { code: 'financial_reports.view',       name: 'عرض تقارير البنوك والصناديق',    module: 'treasury' },
];