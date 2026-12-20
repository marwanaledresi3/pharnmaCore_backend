const router = require('express').Router();
const connectionRoutes = require('./connectionRoutes');
const postRoutes = require('./postRoutes');
const globalProductRoutes = require('./globalProductRoutes');
const expenseRoutes = require('./expenseRoutes');
const branchRoutes = require('./branchRoutes');
const b2bRoutes = require('./b2bRoutes');
const postsRoutes = require('./postsRoutes');
const unitsRoutes = require('./unitsRoutes');  
const custodyRoutes = require('./custodyRoutes');


router.use('/payment-allocations', require('./paymentAllocationRoutes'));
router.use('/payment-groups', require('./paymentGroupRoutes'));
router.use('/tax-rates', require('./taxRateRoutes'));

router.use('/onboarding', require('./onboardingRoutes'));
router.use('/provisioning', require('./companyProvisioningRoutes'));
router.use('/opening-balances', require('./openingBalanceRoutes'));

router.use('/preferences', require('./userPreferenceRoutes'));
router.use('/analytics',   require('./executiveReportRoutes'));

router.use('/contracts',   require('./serviceContractRoutes'));
router.use('/schedules',   require('./contractBillingRoutes'));
router.use('/work-orders', require('./workOrderRoutes'));
router.use('/timesheets', require('./timesheetRoutes'));
router.use('/claims',          require('./projectClaimRoutes'));
router.use('/subcontractors',  require('./subcontractorRoutes'));
router.use('/material-issues', require('./projectMaterialRoutes'));
router.use('/projects',                 require('./projectRoutes'));

router.use('/work-centers',        require('./workCenterRoutes'));
router.use('/boms',                require('./bomRoutes'));
router.use('/production-orders',   require('./productionOrderRoutes'));
router.use('/production-consumption',   require('./productionConsumptionRoutes'));
router.use('/production-output',   require('./productionOutputRoutes'));
router.use('/quality-inspections', require('./qualityInspectionRoutes'));
router.use('/modules',        require('./moduleRoutes'));
router.use('/cost-centers',   require('./costCenterRoutes'));
router.use('/fiscal-periods', require('./fiscalYearRoutes'));

router.use('/approval-workflows', require('./approvalWorkflowRoutes'));
router.use('/approvals',          require('./approvalRoutes'));

router.use('/cash-registers',       require('./cashRegistersRoutes'));
router.use('/bank-accounts',        require('./bankAccountRoutes'));
router.use('/cash-shifts',          require('./cashShiftRoutes'));
router.use('/bank-transactions',    require('./bankTransactionRoutes'));
router.use('/cheques',              require('./chequeRoutes'));
router.use('/bank-reconciliations', require('./bankReconciliationRoutes'));
router.use('/treasury-reports',     require('./treasuryReportRoutes'));

router.use('/custodies', custodyRoutes);
router.use('/fixed-assets', require('./fixedAssetRoutes'));

router.use('/settings', require('./settingsRoutes'));
router.use('/hr/dashboard', require('./hr/dashboardRoutes'));
router.use('/departments', require('./departmentRoutes'));
router.use('/job-titles',  require('./jobTitleRoutes'));
router.use('/employees',   require('./employeeRoutes'));
router.use('/attendance',     require('./attendanceRoutes'));
router.use('/leave-types',    require('./leaveTypeRoutes'));
router.use('/leave-requests', require('./leaveRequestRoutes'));
router.use('/leave-balances', require('./leaveBalanceRoutes'));
router.use('/payroll',     require('./payrollRoutes'));

router.use('/cash-registers',                require('./cashRegistersRoutes'));
router.use('/goods-receipts', require('./goodsReceiptRoutes'));
router.use('/delivery-notes', require('./deliveryNoteRoutes'));
router.use('/notes', require('./noteRoutes'));
router.use('/stock-adjustments', require('./stockAdjustmentRoutes'));
router.use('/stock-transfers', require('./stockTransferRoutes'));
router.use('/documents', require('./documentsRoutes'));
router.use('/units', unitsRoutes);
router.use('/b2b', b2bRoutes);
router.use('/posts', postsRoutes);
router.use('/branches', branchRoutes);
router.use('/expenses', expenseRoutes);
router.use('/global-products', globalProductRoutes);
router.use('/auth',            require('./authRoutes'));
router.use('/users',           require('./userRoutes'));
router.use('/roles',           require('./roleRoutes'));
router.use('/companies',       require('./companyRoutes'));
router.use('/accounts',        require('./accountRoutes'));
router.use('/journal-entries', require('./journalEntryRoutes'));
router.use('/products',        require('./productRoutes'));
router.use('/warehouses',      require('./warehouseRoutes'));
router.use('/customers',       require('./customerRoutes'));
router.use('/batches',         require('./batchRoutes'));
router.use('/sales-orders',    require('./salesOrderRoutes'));
router.use('/invoices', require('./invoiceRoutes'));
router.use('/payments', require('./paymentRoutes'));
router.use('/suppliers', require('./supplierRoutes'));
router.use('/purchase-orders', require('./purchaseOrderRoutes'));
router.use('/reports', require('./reportRoutes'));
router.use('/currencies', require('./currencyRoutes'));
router.use('/exchange-rates', require('./exchangeRateRoutes'));
router.use('/notifications', require('./notificationRoutes'));
router.use('/portal', require('./portalRoutes'));
router.use('/returns', require('./returnRoutes'));
router.use('/pdf', require('./pdfRoutes'));
router.use('/connections', connectionRoutes);
router.use('/posts', postRoutes);
router.use('/public', require('./publicRoutes'));   
router.use('/dashboard', require('./dashboardRoutes'));

router.use('/purchase-requests', require('./purchaseRequestRoutes'));
router.use('/rfqs',              require('./rfqRoutes'));
router.use('/sales-quotations',  require('./salesQuotationRoutes'));

router.use('/crm', require('./crmRoutes'));
router.use('/budgets', require('./budgetRoutes'));
router.use('/pos', require('./posRoutes'));

router.use('/pharma', require('./pharmaRoutes'));
module.exports = router;
