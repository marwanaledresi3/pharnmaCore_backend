// services/treasury/bankStatementService.js
const ApiError = require('../../errors/ApiError');
const BankStatement = require('../../models/BankStatement');
const NumberingService = require('../numberingService');
const { withTenantTx, round2, sha256 } = require('./treasuryHelper');

/**
 * محلل CSV يدعم الفواصل وعلامات التنصيص وBOM
 */
function parseCsvBuffer(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  const lines = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || (ch === '\r' && next === '\n')) {
      if (ch === '\r') i++;
      row.push(field.trim());
      if (row.some((v) => v !== '')) lines.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((v) => v !== '')) lines.push(row);
  }

  if (lines.length < 2) {
    throw new ApiError(400, 'ملف CSV فارغ أو لا يحتوي على صفوف بيانات');
  }

  const headers = lines[0].map((h) => h.toLowerCase().trim());
  return lines.slice(1).map((cols) => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = cols[idx] ?? ''; });
    return obj;
  });
}

function parseExcelBuffer(buffer) {
  let XLSX;
  try {
    XLSX = require('xlsx');
  } catch {
    throw new ApiError(400, 'مكتبة xlsx غير مثبتة على الخادم — استخدم CSV أو أرسل صفوف JSON المحللة');
  }
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!rows.length) throw new ApiError(400, 'ملف Excel فارغ');
  return rows.map((r) => {
    const norm = {};
    for (const [k, v] of Object.entries(r)) {
      norm[String(k).toLowerCase().trim()] = v;
    }
    return norm;
  });
}

function normalizeRow(raw, index, dayOccurrenceMap) {
  const txDateRaw = raw.transaction_date || raw.date || raw['تاريخ الحركة'] || raw['التاريخ'];
  if (!txDateRaw) {
    throw new ApiError(400, `السطر ${index + 1}: transaction_date مفقود`);
  }
  const txDate = txDateRaw instanceof Date
    ? txDateRaw.toISOString().slice(0, 10)
    : String(txDateRaw).slice(0, 10);

  const valueDateRaw = raw.value_date || raw['تاريخ القيمة'];
  const valueDate = valueDateRaw
    ? (valueDateRaw instanceof Date ? valueDateRaw.toISOString().slice(0, 10) : String(valueDateRaw).slice(0, 10))
    : txDate;

  const debit = round2(raw.debit_amount ?? raw.debit ?? raw['مدين'] ?? 0);
  const credit = round2(raw.credit_amount ?? raw.credit ?? raw['دائن'] ?? 0);

  if ((debit > 0 && credit > 0) || (debit <= 0 && credit <= 0)) {
    throw new ApiError(400, `السطر ${index + 1}: يجب أن يحتوي إما مدين أو دائن أكبر من صفر`);
  }

  const description = String(raw.description || raw.details || raw['البيان'] || '').trim();
  const referenceNumber = String(raw.reference_number || raw.reference || raw['المرجع'] || '').trim() || null;
  const externalId = String(raw.external_transaction_id || raw.tx_id || '').trim() || null;
  const runningBalance = raw.running_balance !== undefined && raw.running_balance !== ''
    ? round2(raw.running_balance)
    : null;

  // بصمة منع التكرار مع عدّاد التكرارات المتماثلة في نفس اليوم ونفس الملف
  const baseKey = `${txDate}|${debit}|${credit}|${description.toLowerCase()}|${referenceNumber || ''}|${runningBalance ?? ''}`;
  const occ = (dayOccurrenceMap.get(baseKey) || 0) + 1;
  dayOccurrenceMap.set(baseKey, occ);

  return {
    line_number: index + 1,
    transaction_date: txDate,
    value_date: valueDate,
    description: description || null,
    reference_number: referenceNumber,
    debit_amount: debit,
    credit_amount: credit,
    running_balance: runningBalance,
    external_transaction_id: externalId,
    dedup_hash: externalId ? null : sha256(`${baseKey}|#${occ}`),
  };
}

const listImports = async (companyId, filters) => BankStatement.listImports(companyId, filters);
const listLines = async (companyId, filters) => BankStatement.listLines(companyId, filters);

const importStatement = async (companyId, userId, payload, file = null) => {
  return withTenantTx(companyId, userId, async (client) => {
    const { bank_account_id, period_from, period_to, opening_balance, closing_balance } = payload;
    if (!bank_account_id || !period_from || !period_to) {
      throw new ApiError(400, 'bank_account_id و period_from و period_to مطلوبة');
    }

    const baChk = await client.query(
      `SELECT id FROM bank_accounts WHERE id = $1 AND company_id = $2`,
      [bank_account_id, companyId]
    );
    if (!baChk.rowCount) throw new ApiError(404, 'الحساب البنكي غير موجود');

    let rawRows;
    let fileType = payload.file_type || 'manual';
    let fileName = payload.file_name || 'manual-entry';
    let fileHash = null;

    if (file && file.buffer) {
      fileName = file.originalname || fileName;
      fileHash = sha256(file.buffer);
      const ext = fileName.split('.').pop().toLowerCase();
      if (ext === 'csv') {
        fileType = 'csv';
        rawRows = parseCsvBuffer(file.buffer);
      } else if (ext === 'xlsx' || ext === 'xls') {
        fileType = ext;
        rawRows = parseExcelBuffer(file.buffer);
      } else {
        throw new ApiError(400, 'صيغة الملف غير مدعومة (المسموح: CSV, XLSX, XLS)');
      }
    } else if (Array.isArray(payload.lines) && payload.lines.length > 0) {
      rawRows = payload.lines;
    } else {
      throw new ApiError(400, 'يجب رفع ملف كشف بنكي أو إرسال صفوف الكشف');
    }

    const dayOccurrenceMap = new Map();
    const normalizedLines = rawRows.map((r, i) => normalizeRow(r, i, dayOccurrenceMap));

    const importNumber = await NumberingService.next(client, companyId, 'bank_statement_import', {
      prefix: 'BSI-',
      pad: 5,
    });

    const imp = await BankStatement.createImport(client, companyId, {
      import_number: importNumber,
      bank_account_id,
      file_name: fileName,
      file_type: fileType,
      file_hash: fileHash,
      period_from,
      period_to,
      opening_balance: opening_balance ?? 0,
      closing_balance: closing_balance ?? 0,
      total_lines: normalizedLines.length,
      imported_by: userId,
    });

    let importedLines = 0;
    let skippedDuplicates = 0;

    for (const line of normalizedLines) {
      const inserted = await BankStatement.insertLineIgnoreDuplicate(
        client, companyId, imp.id, bank_account_id, line
      );
      if (inserted) importedLines++;
      else skippedDuplicates++;
    }

    const upd = await client.query(
      `UPDATE bank_statement_imports
       SET imported_lines = $1,
           skipped_duplicates = $2,
           status = 'completed'
       WHERE id = $3
       RETURNING *`,
      [importedLines, skippedDuplicates, imp.id]
    );

    return upd.rows[0];
  });
};

module.exports = {
  listImports,
  listLines,
  importStatement,
};