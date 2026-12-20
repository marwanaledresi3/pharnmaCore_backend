// services/hr/payrollService.js
const db = require('../../config/pool');
const {
  requireActiveAccountsByRole,
  assertBalanced,
  verifyJournalEntry,
} = require('../journalHelper');
const NumberingService = require('../numberingService');
const ApiError = require('../../errors/ApiError');
const JournalEntry = require('../../models/JournalEntry');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

function getMonthBounds(year, month) {
  const y = Number(year);
  const m = Number(month);
  if (!Number.isInteger(y) || y < 2000 || y > 2100 || !Number.isInteger(m) || m < 1 || m > 12) {
    throw new ApiError(400, 'السنة أو الشهر غير صالح لحساب الرواتب');
  }
  const start = new Date(Date.UTC(y, m - 1, 1));
  const next = new Date(Date.UTC(y, m, 1));
  return {
    startDate: start.toISOString().slice(0, 10),
    nextMonthDate: next.toISOString().slice(0, 10),
  };
}

class PayrollService {
  /**
   * حساب مسير رواتب (draft) لشهر معين
   * لا ينشئ قيداً محاسبياً بعد
   */
  async calculate(companyId, { year, month, paymentDate, createdBy }) {
    const { startDate, nextMonthDate } = getMonthBounds(year, month);
    const client = await db.connect();
    let destroyClient = false;

    try {
      await client.query('BEGIN');
      await setTenantContext(client, companyId, createdBy);

      // منع تكرار مسير نشط لنفس الفترة
      const existingRun = await client.query(
        `SELECT id, run_number, status
           FROM payroll_runs
          WHERE company_id = $1
            AND period_year = $2
            AND period_month = $3
            AND status <> 'cancelled'
          LIMIT 1`,
        [companyId, Number(year), Number(month)]
      );
      if (existingRun.rowCount) {
        throw new ApiError(
          409,
          `يوجد مسير رواتب مسبق لهذه الفترة (${existingRun.rows[0].run_number})`
        );
      }

      // 1) جلب الموظفين النشطين
      const { rows: employees } = await client.query(
        `SELECT * FROM employees
          WHERE company_id = $1 AND status IN ('active','on_leave')
          ORDER BY employee_number`,
        [companyId]
      );
      if (!employees.length) {
        throw new ApiError(400, 'لا يوجد موظفون نشطون لحساب الرواتب');
      }

      // 2) جلب الحضور والغياب للشهر
      const { rows: attendance } = await client.query(
        `SELECT employee_id,
                COUNT(*) FILTER (WHERE status = 'absent') AS absent_days,
                COALESCE(SUM(overtime_hours), 0)          AS overtime_hours
           FROM attendance
          WHERE company_id = $1
            AND work_date >= $2::date AND work_date < $3::date
          GROUP BY employee_id`,
        [companyId, startDate, nextMonthDate]
      );
      const attMap = Object.fromEntries(attendance.map((a) => [a.employee_id, a]));

      // 3) جلب الإجازات غير مدفوعة الأجر
      const { rows: unpaidLeaves } = await client.query(
        `SELECT lr.employee_id, COALESCE(SUM(lr.days_count), 0) AS days
           FROM leave_requests lr
           JOIN leave_types lt ON lt.id = lr.leave_type_id AND lt.company_id = lr.company_id
          WHERE lr.company_id = $1
            AND lr.status = 'approved'
            AND lt.is_paid = false
            AND lr.start_date < $3::date AND lr.end_date >= $2::date
          GROUP BY lr.employee_id`,
        [companyId, startDate, nextMonthDate]
      );
      const leaveMap = Object.fromEntries(unpaidLeaves.map((l) => [l.employee_id, l]));

      // 4) رقم المسير
      const runNumber = await NumberingService.next(client, companyId, 'PAYROLL');

      // 5) إنشاء مسير الرواتب
      const { rows: [run] } = await client.query(
        `INSERT INTO payroll_runs
           (company_id, run_number, period_year, period_month, payment_date, status, created_by)
         VALUES ($1, $2, $3, $4, $5, 'draft', $6)
         RETURNING *`,
        [companyId, runNumber, Number(year), Number(month), paymentDate, createdBy]
      );

      // 6) حساب كل موظف
      let totalGross = 0;
      let totalDeductions = 0;
      let totalNet = 0;

      for (const emp of employees) {
        const calc = this._calcEmployee(emp, attMap[emp.id], leaveMap[emp.id]);
        await client.query(
          `INSERT INTO payroll_items
             (company_id, payroll_run_id, employee_id,
              basic_salary, housing_allowance, transport_allowance, other_allowances,
              overtime_amount, bonus_amount, gross_salary,
              absence_deduction, tax_deduction, social_insurance,
              loan_deduction, other_deductions, total_deductions, net_salary)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [
            companyId, run.id, emp.id,
            calc.basic_salary, calc.housing_allowance, calc.transport_allowance,
            calc.other_allowances, calc.overtime_amount, calc.bonus_amount,
            calc.gross_salary, calc.absence_deduction, calc.tax_deduction,
            calc.social_insurance, calc.loan_deduction, calc.other_deductions,
            calc.total_deductions, calc.net_salary,
          ]
        );
        totalGross = round2(totalGross + calc.gross_salary);
        totalDeductions = round2(totalDeductions + calc.total_deductions);
        totalNet = round2(totalNet + calc.net_salary);
      }

      // 7) تحديث الإجماليات مع عزل الشركة
      await client.query(
        `UPDATE payroll_runs
            SET total_gross = $1, total_deductions = $2, total_net = $3
          WHERE id = $4 AND company_id = $5`,
        [totalGross, totalDeductions, totalNet, run.id, companyId]
      );

      await client.query('COMMIT');
      return {
        ...run,
        total_gross: totalGross,
        total_deductions: totalDeductions,
        total_net: totalNet,
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rbErr) {
        destroyClient = true;
        console.error('[payrollService.calculate] ROLLBACK failed:', rbErr.message);
      }
      throw err;
    } finally {
      client.release(destroyClient);
    }
  }

  /**
   * منطق حساب راتب موظف واحد
   */
  _calcEmployee(emp, att, leave) {
    const workingDays = 30;
    const basic = Number(emp.basic_salary) || 0;
    const housing = Number(emp.housing_allowance) || 0;
    const transport = Number(emp.transport_allowance) || 0;
    const other = Number(emp.other_allowances) || 0;
    const baseCompensation = basic + housing + transport + other;
    const dailyRate = baseCompensation / workingDays;

    const absentDays = att ? parseInt(att.absent_days, 10) || 0 : 0;
    const unpaidDays = leave ? Number(leave.days) || 0 : 0;
    const absenceDeduction = Math.min(baseCompensation, (absentDays + unpaidDays) * dailyRate);

    const overtimeHours = att ? Number(att.overtime_hours) || 0 : 0;
    const overtimeAmount = overtimeHours * (dailyRate / 8) * 1.5;

    const socialInsurance = basic * 0.0975;

    const taxableIncome = basic + housing + transport - socialInsurance;
    const taxDeduction = taxableIncome > 3000 ? (taxableIncome - 3000) * 0.05 : 0;

    const grossSalary = baseCompensation + overtimeAmount;
    const totalDeductions = Math.min(grossSalary, absenceDeduction + socialInsurance + taxDeduction);
    const netSalary = Math.max(0, grossSalary - totalDeductions);

    return {
      basic_salary: round2(basic),
      housing_allowance: round2(housing),
      transport_allowance: round2(transport),
      other_allowances: round2(other),
      overtime_amount: round2(overtimeAmount),
      bonus_amount: 0,
      gross_salary: round2(grossSalary),
      absence_deduction: round2(absenceDeduction),
      tax_deduction: round2(taxDeduction),
      social_insurance: round2(socialInsurance),
      loan_deduction: 0,
      other_deductions: 0,
      total_deductions: round2(totalDeductions),
      net_salary: round2(netSalary),
    };
  }

  /**
   * ترحيل مسير الرواتب → إنشاء قيد محاسبي عبر roleKeys
   */
  async post(companyId, runId, userId) {
    const client = await db.connect();
    let destroyClient = false;

    try {
      await client.query('BEGIN');
      await setTenantContext(client, companyId, userId);

      // قفل المسير
      const { rows: [run] } = await client.query(
        `SELECT * FROM payroll_runs WHERE id = $1 AND company_id = $2 FOR UPDATE`,
        [runId, companyId]
      );
      if (!run) throw new ApiError(404, 'مسير الرواتب غير موجود');
      if (run.status === 'paid' || run.journal_entry_id) {
        throw new ApiError(400, 'المسير مُرحّل مسبقاً');
      }
      if (run.status === 'cancelled') {
        throw new ApiError(400, 'المسير ملغى');
      }

      const accounts = await requireActiveAccountsByRole(
        client,
        companyId,
        [
          'SALARIES_EXPENSE',
          'SOCIAL_INSURANCE_EXPENSE',
          'SALARIES_PAYABLE',
          'SOCIAL_INSURANCE_PAYABLE',
          'INCOME_TAX_PAYABLE',
        ],
        'في ترحيل مسير الرواتب'
      );

      // إجماليات البنود مع عزل الشركة
      const { rows: [totals] } = await client.query(
        `SELECT
           COALESCE(SUM(basic_salary), 0)      AS total_basic,
           COALESCE(SUM(gross_salary), 0)      AS gross,
           COALESCE(SUM(absence_deduction), 0) AS absence_ded,
           COALESCE(SUM(social_insurance), 0)  AS social_emp,
           COALESCE(SUM(tax_deduction), 0)     AS tax,
           COALESCE(SUM(net_salary), 0)        AS net
         FROM payroll_items
        WHERE payroll_run_id = $1 AND company_id = $2`,
        [runId, companyId]
      );

      const grossExpense = round2(Number(totals.gross) - Number(totals.absence_ded));
      const employerSocial = round2(Number(totals.total_basic) * 0.12);
      const totalSocialLiab = round2(Number(totals.social_emp) + employerSocial);
      const taxLiab = round2(Number(totals.tax));
      const netLiab = round2(Number(totals.net));

      const lines = [
        {
          account_id: accounts.SALARIES_EXPENSE,
          debit: grossExpense,
          credit: 0,
          description: `رواتب ${run.run_number}`,
        },
        {
          account_id: accounts.SOCIAL_INSURANCE_EXPENSE,
          debit: employerSocial,
          credit: 0,
          description: 'تأمينات - حصة الشركة',
        },
        {
          account_id: accounts.SALARIES_PAYABLE,
          debit: 0,
          credit: netLiab,
          description: 'صافي رواتب مستحقة',
        },
        {
          account_id: accounts.SOCIAL_INSURANCE_PAYABLE,
          debit: 0,
          credit: totalSocialLiab,
          description: 'تأمينات مستحقة',
        },
        {
          account_id: accounts.INCOME_TAX_PAYABLE,
          debit: 0,
          credit: taxLiab,
          description: 'ضريبة دخل مستحقة',
        },
      ].filter((l) => l.debit > 0 || l.credit > 0);

      assertBalanced(lines, 'في مسير الرواتب');

      const journalEntry = await JournalEntry.create(client, companyId, {
        entry_date: run.payment_date,
        description: `مسير رواتب ${run.run_number} — ${run.period_month}/${run.period_year}`,
        source_type: 'payroll',
        source_id: run.id,
        created_by: userId,
        lines,
      });

      await verifyJournalEntry(client, journalEntry.id, 'في مسير الرواتب');
      await JournalEntry.post(client, companyId, journalEntry.id, userId);

      await client.query(
        `UPDATE payroll_runs
            SET journal_entry_id = $1, status = 'paid', approved_by = $2, approved_at = NOW()
          WHERE id = $3 AND company_id = $4`,
        [journalEntry.id, userId, runId, companyId]
      );

      await client.query('COMMIT');
      return { runId, journalEntryId: journalEntry.id };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rbErr) {
        destroyClient = true;
        console.error('[payrollService.post] ROLLBACK failed:', rbErr.message);
      }
      throw err;
    } finally {
      client.release(destroyClient);
    }
  }
}

module.exports = new PayrollService();