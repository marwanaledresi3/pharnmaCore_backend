// services/pharma/pharmaSafetyService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const { setTenantContext } = require('../treasury/treasuryHelper');

async function runInTx(companyId, userId, exec) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const r = await exec(client);
    await client.query('COMMIT');
    return r;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    throw mapErr(err);
  } finally { client.release(); }
}

function mapErr(err) {
  if (err instanceof ApiError) return err;
  if (err.code === '23505') return new ApiError(409, 'سجل مكرر');
  if (['23503', '23514', '22007', '22008', '22P02', '22003'].includes(err.code)) {
    return new ApiError(400, 'البيانات لا تطابق قيود قاعدة البيانات');
  }
  if (err.code === 'P0001') return new ApiError(400, err.message);
  return err;
}

async function isEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1,'pharma_safety') AS m,
            COALESCE((SELECT value #>> '{}' FROM settings
                       WHERE company_id=$1 AND key='pharma_safety_enabled'),'true') AS s`,
    [companyId]);
  return rows[0]?.m === true && rows[0]?.s !== 'false';
}

function normalizeItems(productIds, items) {
  const quantities = new Map();
  const expectedIds = new Set(productIds);
  const source = Array.isArray(items) && items.length
    ? items
    : productIds.map((product_id) => ({ product_id, quantity: 1 }));

  for (const item of source) {
    const productId = typeof item?.product_id === 'string' ? item.product_id.toLowerCase() : '';
    const quantity = Number(item?.quantity);
    if (!productId || !expectedIds.has(productId) || !Number.isFinite(quantity) || quantity <= 0) {
      throw new ApiError(400, 'بنود الفحص أو كمياتها غير صالحة');
    }
    quantities.set(productId, (quantities.get(productId) || 0) + quantity);
  }

  if (quantities.size !== expectedIds.size) {
    throw new ApiError(400, 'يجب إرسال كمية لكل منتج في الفحص');
  }

  return [...quantities.entries()]
    .map(([product_id, quantity]) => ({ product_id, quantity }))
    .sort((a, b) => a.product_id.localeCompare(b.product_id));
}

async function resolvePatient(client, companyId, customerId, input = {}, lock = false) {
  const patient = input && typeof input === 'object' && !Array.isArray(input) ? { ...input } : {};
  if (!customerId) return patient;
  customerId = customerId.toLowerCase();

  const { rows: customers } = await client.query(
    `SELECT id FROM customers WHERE id=$1 AND company_id=$2`,
    [customerId, companyId]
  );
  if (!customers.length) throw new ApiError(404, 'العميل غير موجود');

  const { rows } = await client.query(
    `SELECT is_pregnant, is_breastfeeding, allergies, chronic_conditions
       FROM patient_profiles
      WHERE company_id=$1 AND customer_id=$2
      ${lock ? 'FOR SHARE' : ''}`,
    [companyId, customerId]
  );
  if (!rows.length) return patient;

  const profile = rows[0];
  return {
    ...patient,
    allergies: profile.allergies || [],
    conditions: profile.chronic_conditions || [],
    pregnant: profile.is_pregnant === true,
    lactating: profile.is_breastfeeding === true,
  };
}

function severityRank(severity) {
  return ({ contraindicated: 4, major: 3, moderate: 2, unknown: 2, minor: 1 })[severity] || 0;
}

async function applyPrescriptionCheck(client, {
  companyId,
  customerId,
  prescriptionId,
  items,
  result,
  consume = false,
}) {
  const productIds = items.map((item) => item.product_id);
  const { rows: products } = await client.query(
    `SELECT p.id, p.name,
            COALESCE(gp.requires_prescription, false) AS requires_prescription,
            COALESCE(gp.is_controlled, false) AS is_controlled
       FROM products p
       LEFT JOIN global_products gp ON gp.id = p.global_product_id
      WHERE p.company_id=$1 AND p.id=ANY($2::uuid[])`,
    [companyId, productIds]
  );
  if (products.length !== productIds.length) {
    throw new ApiError(400, 'أحد المنتجات غير موجود في الشركة');
  }
  const productById = new Map(products.map((product) => [product.id, product]));
  const requiredItems = items.filter((item) => {
    const product = productById.get(item.product_id);
    return product && (product.requires_prescription || product.is_controlled);
  });
  if (!requiredItems.length) return { result, prescriptionBlocked: false };

  const { rows: settings } = await client.query(
    `SELECT value #>> '{}' AS value
       FROM settings
      WHERE company_id=$1 AND key='pharma_enforce_prescription'`,
    [companyId]
  );
  const enforcePrescription = settings[0]?.value === 'true';

  let prescription = null;
  let prescriptionItems = [];
  if (prescriptionId) {
    const { rows } = await client.query(
      `SELECT id, customer_id, status,
              prescribed_date <= CURRENT_DATE
                AND (valid_until IS NULL OR valid_until >= CURRENT_DATE) AS date_valid
         FROM prescriptions
        WHERE id=$1 AND company_id=$2
        ${consume ? 'FOR UPDATE' : ''}`,
      [prescriptionId, companyId]
    );
    prescription = rows[0] || null;
    if (prescription && prescription.status === 'active' &&
        prescription.customer_id === customerId && prescription.date_valid === true) {
      const { rows: lines } = await client.query(
        `SELECT id, product_id, prescribed_quantity, dispensed_quantity
           FROM prescription_items
          WHERE company_id=$1 AND prescription_id=$2 AND product_id IS NOT NULL
          ORDER BY id
          ${consume ? 'FOR UPDATE' : ''}`,
        [companyId, prescriptionId]
      );
      prescriptionItems = lines;
    } else {
      prescription = null;
    }
  }

  const remainingByProduct = new Map();
  for (const line of prescriptionItems) {
    const remaining = Math.max(0, Number(line.prescribed_quantity) - Number(line.dispensed_quantity));
    remainingByProduct.set(line.product_id, (remainingByProduct.get(line.product_id) || 0) + remaining);
  }

  const evaluation = requiredItems.map((item) => {
    const product = productById.get(item.product_id);
    const remaining = remainingByProduct.get(item.product_id) || 0;
    const covered = Boolean(prescription) && remaining >= item.quantity;
    let issue = null;
    if (!prescriptionId) issue = 'لا توجد وصفة مرتبطة بعملية البيع';
    else if (!prescription) issue = 'الوصفة غير نشطة أو منتهية أو لا تخص العميل المحدد';
    else if (!covered) issue = `الكمية المتبقية في الوصفة (${remaining}) أقل من الكمية المطلوبة (${item.quantity})`;
    return { ...item, name: product.name, covered, remaining, issue };
  });

  const allCovered = evaluation.every((item) => item.covered);
  if (consume && prescription && allCovered) {
    for (const item of evaluation) {
      let quantityToDispense = item.quantity;
      for (const line of prescriptionItems.filter((entry) => entry.product_id === item.product_id)) {
        if (quantityToDispense <= 0) break;
        const remaining = Math.max(0, Number(line.prescribed_quantity) - Number(line.dispensed_quantity));
        const quantity = Math.min(remaining, quantityToDispense);
        if (quantity <= 0) continue;
        await client.query(
          `UPDATE prescription_items
              SET dispensed_quantity=dispensed_quantity+$3
            WHERE id=$1 AND company_id=$2`,
          [line.id, companyId, quantity]
        );
        line.dispensed_quantity = Number(line.dispensed_quantity) + quantity;
        quantityToDispense -= quantity;
      }
    }
  }

  const alerts = Array.isArray(result.alerts) ? result.alerts : [];
  const byProduct = new Map(evaluation.map((item) => [item.product_id, item]));
  const updatedAlerts = [];
  for (const alert of alerts) {
    const item = alert.kind === 'prescription_required' ? byProduct.get(alert.product_a) : null;
    if (!item) {
      updatedAlerts.push(alert);
      continue;
    }
    if (item.covered) continue;
    if (enforcePrescription) {
      updatedAlerts.push({
        ...alert,
        severity: 'major',
        title: `وصفة صالحة مطلوبة: ${item.name}`,
        detail: item.issue,
        blocking: true,
        prescription_issue: item.issue,
      });
    } else {
      updatedAlerts.push(alert);
    }
  }

  for (const item of evaluation) {
    const hasPrescriptionAlert = updatedAlerts.some(
      (alert) => alert.kind === 'prescription_required' && alert.product_a === item.product_id
    );
    if (!item.covered && enforcePrescription && !hasPrescriptionAlert) {
      updatedAlerts.push({
        alert_key: `rx-${item.product_id}`,
        kind: 'prescription_required',
        severity: 'major',
        action: 'inform',
        product_a: item.product_id,
        product_b: null,
        name_a: item.name,
        name_b: null,
        ingredient_a: null,
        ingredient_b: null,
        title: `وصفة صالحة مطلوبة: ${item.name}`,
        detail: item.issue,
        rule_id: null,
        source: 'prescriptions',
        evidence: 'established',
        blocking: true,
        prescription_issue: item.issue,
      });
    }
  }

  result.alerts = updatedAlerts;
  result.summary = result.summary || {};
  result.summary.alert_count = updatedAlerts.length;
  result.summary.has_blocking = updatedAlerts.some((alert) => alert.blocking === true);
  const maxSeverity = updatedAlerts.reduce(
    (max, alert) => severityRank(alert.severity) > severityRank(max) ? alert.severity : max,
    null
  );
  result.summary.max_severity = maxSeverity;
  result.summary.counts = updatedAlerts.reduce((counts, alert) => {
    counts[alert.severity] = (counts[alert.severity] || 0) + 1;
    return counts;
  }, {});
  result.decision = result.summary.has_blocking ? 'blocked' : 'cleared';

  return {
    result,
    prescriptionBlocked: enforcePrescription && evaluation.some((item) => !item.covered),
    enforcePrescription,
  };
}

async function persistCheckContext(client, result, {
  companyId, customerId, prescriptionId, patient,
}) {
  if (!result.check_id) return;
  const { rowCount } = await client.query(
    `UPDATE pharma_safety_checks
        SET customer_id=$2, prescription_id=$3, patient=$4::jsonb, result=$5::jsonb,
            max_severity=$6, has_blocking=$7, decision=$8
      WHERE id=$1 AND company_id=$9`,
    [
      result.check_id,
      customerId || null,
      prescriptionId || null,
      JSON.stringify(patient),
      JSON.stringify(result),
      result.summary.max_severity || null,
      result.summary.has_blocking === true,
      result.decision || (result.summary.has_blocking ? 'blocked' : 'cleared'),
      companyId,
    ]
  );
  if (rowCount !== 1) throw new Error('Failed to update pharma safety check context');
}

// ═══════════════════════════════════════════════════════════════
// فحص
// ═══════════════════════════════════════════════════════════════
async function check(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    if (!(await isEnabled(client, companyId))) {
      return { skipped: true, reason: 'وحدة السلامة الدوائية غير مفعلة', alerts: [], summary: { has_blocking: false } };
    }
    const ids = Array.isArray(payload.product_ids)
      ? [...new Set(payload.product_ids.filter(Boolean).map((id) => String(id).toLowerCase()))].sort()
      : [];
    if (!ids.length) throw new ApiError(400, 'product_ids مطلوبة');
    if (ids.length > 200) throw new ApiError(400, 'الحد الأقصى 200 منتج في الفحص الواحد');

    const items = normalizeItems(ids, payload.items);
    const customerId = payload.customer_id ? String(payload.customer_id).toLowerCase() : null;
    const prescriptionId = payload.prescription_id ? String(payload.prescription_id).toLowerCase() : null;
    const patient = await resolvePatient(client, companyId, customerId, payload.patient || {});
    const { rows } = await client.query(
      `SELECT public.fn_pharma_check_interactions($1,$2::uuid[],$3::jsonb,$4,$5::uuid,$6,$7) AS result`,
      [companyId, ids, JSON.stringify(patient),
       payload.source_type || 'manual', payload.reference_id || null, userId,
       payload.persist !== false]);
    const checked = await applyPrescriptionCheck(client, {
      companyId,
      customerId,
      prescriptionId,
      items,
      result: rows[0].result,
    });
    await persistCheckContext(client, checked.result, {
      companyId,
      customerId,
      prescriptionId,
      patient,
    });
    return checked.result;
  });
}

/** يُستخدم من POS داخل نفس المعاملة */
async function checkForTransaction(client, companyId, userId, {
  productIds, items, customerId, prescriptionId, patient, sourceType, referenceId, override, canOverride,
}) {
  if (!(await isEnabled(client, companyId))) return { skipped: true, check_id: null };

  customerId = customerId ? String(customerId).toLowerCase() : null;
  prescriptionId = prescriptionId ? String(prescriptionId).toLowerCase() : null;
  const ids = [...new Set(productIds.filter(Boolean).map((id) => String(id).toLowerCase()))].sort();
  const requestedItems = normalizeItems(ids, items);
  const resolvedPatient = await resolvePatient(client, companyId, customerId, patient || {}, true);
  const { rows } = await client.query(
    `SELECT public.fn_pharma_check_interactions($1,$2::uuid[],$3::jsonb,$4,$5::uuid,$6,true) AS result`,
    [companyId, ids, JSON.stringify(resolvedPatient), sourceType, referenceId, userId]);
  const checked = await applyPrescriptionCheck(client, {
    companyId,
    customerId,
    prescriptionId,
    items: requestedItems,
    result: rows[0].result,
    consume: Boolean(prescriptionId),
  });
  const result = checked.result;
  await persistCheckContext(client, result, {
    companyId, customerId, prescriptionId, patient: resolvedPatient,
  });

  if (checked.prescriptionBlocked) {
    const first = result.alerts.find(
      (alert) => alert.kind === 'prescription_required' && alert.prescription_issue
    );
    throw new ApiError(409, first?.detail || 'لا يمكن إتمام البيع دون وصفة صالحة');
  }

  if (!result.summary?.has_blocking) return { check_id: result.check_id, result };

  // يوجد مانع — يتطلّب إقرار
  if (!override) {
    const top = (result.alerts || []).filter(a => a.blocking).slice(0, 3)
      .map(a => a.title).join(' | ');
    throw new ApiError(409, `تفاعل دوائي مانع — يتطلب إقرار صيدلي: ${top}`);
  }
  if (!canOverride) {
    throw new ApiError(403, 'لا تملك صلاحية تجاوز التحذير الدوائي (pharma.override_interaction)');
  }
  const reason = String(override.reason || '').trim();
  if (reason.length < 10) {
    throw new ApiError(400, 'سبب التجاوز مطلوب (10 أحرف على الأقل)');
  }

  const blockingKeys = (result.alerts || []).filter(a => a.blocking).map(a => a.alert_key);
  const { rows: previousChecks } = await client.query(
    `SELECT result
       FROM pharma_safety_checks
      WHERE id=$1 AND company_id=$2 AND source_type=$3 AND performed_by=$4
        AND product_ids=$5::uuid[] AND patient=$6::jsonb AND reference_id IS NULL
        AND customer_id IS NOT DISTINCT FROM $7::uuid
        AND prescription_id IS NOT DISTINCT FROM $8::uuid
        AND performed_at >= now() - interval '10 minutes'`,
    [override.check_id, companyId, sourceType, userId, ids, JSON.stringify(resolvedPatient),
      customerId || null, prescriptionId || null]
  );
  const previousBlockingKeys = (previousChecks[0]?.result?.alerts || [])
    .filter(a => a.blocking)
    .map(a => a.alert_key)
    .sort();
  if (!previousChecks.length || JSON.stringify(previousBlockingKeys) !== JSON.stringify([...blockingKeys].sort())) {
    throw new ApiError(409, 'تغيرت تنبيهات السلة أو انتهت صلاحية الفحص — أعد الفحص');
  }

  const acked = new Set(Array.isArray(override.ack_keys) ? override.ack_keys : []);
  const missing = blockingKeys.filter(k => !acked.has(k));
  if (missing.length) {
    throw new ApiError(400, `يجب الإقرار على كل التنبيهات المانعة (${missing.length} متبقٍ)`);
  }

  for (const a of (result.alerts || []).filter(x => acked.has(x.alert_key))) {
    await client.query(
      `INSERT INTO pharma_safety_alert_acks (company_id, check_id, alert_key, severity, acknowledged_by)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (check_id, alert_key) DO NOTHING`,
      [companyId, result.check_id, a.alert_key, a.severity, userId]);
  }

  await client.query(
    `UPDATE pharma_safety_checks
        SET decision='overridden', override_reason=$3, overridden_by=$4, overridden_at=now()
      WHERE id=$1 AND company_id=$2`,
    [result.check_id, companyId, reason, userId]);

  return { check_id: result.check_id, result, overridden: true };
}

function validateTextArray(value, field) {
  if (!Array.isArray(value) || value.length > 100 ||
      value.some((entry) => typeof entry !== 'string' || !entry.trim() || entry.length > 200)) {
    throw new ApiError(400, `${field} يجب أن تكون قائمة نصوص صالحة`);
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

async function getPatientProfile(companyId, userId, customerId) {
  return runInTx(companyId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT customer_id, is_pregnant, is_breastfeeding, allergies,
              chronic_conditions, updated_at
         FROM patient_profiles
        WHERE company_id=$1 AND customer_id=$2`,
      [companyId, customerId]
    );
    return rows[0] || null;
  });
}

async function savePatientProfile(companyId, userId, customerId, payload) {
  if (typeof payload.is_pregnant !== 'boolean' || typeof payload.is_breastfeeding !== 'boolean') {
    throw new ApiError(400, 'حالة الحمل والرضاعة يجب أن تكون قيمًا منطقية');
  }
  const allergies = validateTextArray(payload.allergies || [], 'allergies');
  const conditions = validateTextArray(payload.chronic_conditions || [], 'chronic_conditions');
  return runInTx(companyId, userId, async (client) => {
    const { rows: customers } = await client.query(
      `SELECT id FROM customers WHERE id=$1 AND company_id=$2`,
      [customerId, companyId]
    );
    if (!customers.length) throw new ApiError(404, 'العميل غير موجود');

    const { rows } = await client.query(
      `INSERT INTO patient_profiles
         (company_id, customer_id, is_pregnant, is_breastfeeding, allergies,
          chronic_conditions, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$7)
       ON CONFLICT (company_id, customer_id)
       DO UPDATE SET is_pregnant=EXCLUDED.is_pregnant,
                     is_breastfeeding=EXCLUDED.is_breastfeeding,
                     allergies=EXCLUDED.allergies,
                     chronic_conditions=EXCLUDED.chronic_conditions,
                     updated_by=EXCLUDED.updated_by,
                     updated_at=now()
       RETURNING customer_id, is_pregnant, is_breastfeeding, allergies,
                 chronic_conditions, updated_at`,
      [
        companyId,
        customerId,
        payload.is_pregnant === true,
        payload.is_breastfeeding === true,
        JSON.stringify(allergies),
        JSON.stringify(conditions),
        userId,
      ]
    );
    return rows[0];
  });
}

async function listPrescriptions(companyId, userId, customerId, status = 'active') {
  return runInTx(companyId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT pr.id, pr.prescription_number, pr.customer_id, pr.patient_name,
              pr.prescriber_name, pr.prescriber_license, pr.prescribed_date,
              pr.valid_until, pr.status, pr.notes, pr.created_at,
              COALESCE(
                jsonb_agg(jsonb_build_object(
                  'id', pi.id,
                  'product_id', pi.product_id,
                  'product_name', pi.product_name,
                  'prescribed_quantity', pi.prescribed_quantity,
                  'dispensed_quantity', pi.dispensed_quantity,
                  'remaining_quantity', pi.prescribed_quantity - pi.dispensed_quantity,
                  'dosage_instructions', pi.dosage_instructions
                ) ORDER BY pi.created_at, pi.id) FILTER (WHERE pi.id IS NOT NULL),
                '[]'::jsonb
              ) AS items
         FROM prescriptions pr
         LEFT JOIN prescription_items pi
           ON pi.company_id=pr.company_id AND pi.prescription_id=pr.id
        WHERE pr.company_id=$1 AND pr.customer_id=$2 AND pr.status=$3
          AND ($3 <> 'active' OR (
            pr.prescribed_date <= CURRENT_DATE
            AND (pr.valid_until IS NULL OR pr.valid_until >= CURRENT_DATE)
          ))
        GROUP BY pr.id
        ORDER BY pr.prescribed_date DESC, pr.created_at DESC`,
      [companyId, customerId, status]
    );
    return rows;
  });
}

async function createPrescription(companyId, userId, payload) {
  if (typeof payload.prescription_number !== 'string' || !payload.prescription_number.trim() ||
      typeof payload.patient_name !== 'string' || !payload.patient_name.trim()) {
    throw new ApiError(400, 'رقم الوصفة واسم المريض مطلوبان');
  }
  const items = Array.isArray(payload.items)
    ? payload.items.map((item) => ({
      ...item,
      product_id: typeof item.product_id === 'string' ? item.product_id.toLowerCase() : item.product_id,
    }))
    : payload.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
    throw new ApiError(400, 'يجب إضافة بند واحد على الأقل للوصفة (بحد أقصى 100)');
  }
  const productIds = items.map((item) => item.product_id);
  if (new Set(productIds).size !== productIds.length) {
    throw new ApiError(400, 'لا تكرر المنتج نفسه في بنود الوصفة');
  }
  for (const item of items) {
    if (!item.product_id || !Number.isFinite(Number(item.prescribed_quantity)) ||
        Number(item.prescribed_quantity) <= 0 || Number(item.prescribed_quantity) > 99999999999) {
      throw new ApiError(400, 'المنتج والكمية الموصوفة الصالحة مطلوبان لكل بند');
    }
  }

  return runInTx(companyId, userId, async (client) => {
    const { rows: customers } = await client.query(
      `SELECT id FROM customers WHERE id=$1 AND company_id=$2`,
      [payload.customer_id, companyId]
    );
    if (!customers.length) throw new ApiError(404, 'العميل غير موجود');

    const { rows: products } = await client.query(
      `SELECT id, name FROM products
        WHERE company_id=$1 AND id=ANY($2::uuid[])`,
      [companyId, productIds]
    );
    const productById = new Map(products.map((product) => [product.id, product]));
    if (products.length !== productIds.length) {
      throw new ApiError(400, 'أحد منتجات الوصفة غير موجود في الشركة');
    }

    const { rows: prescriptionRows } = await client.query(
      `INSERT INTO prescriptions
         (company_id, prescription_number, customer_id, patient_name,
          prescriber_name, prescriber_license, prescribed_date, valid_until,
          notes, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::date,CURRENT_DATE),$8::date,$9,$10,$10)
       RETURNING id, prescription_number, customer_id, patient_name,
                 prescriber_name, prescriber_license, prescribed_date,
                 valid_until, status, notes, created_at`,
      [
        companyId,
        payload.prescription_number.trim(),
        payload.customer_id,
        payload.patient_name.trim(),
        payload.prescriber_name || null,
        payload.prescriber_license || null,
        payload.prescribed_date || null,
        payload.valid_until || null,
        payload.notes || null,
        userId,
      ]
    );
    const prescription = prescriptionRows[0];
    const savedItems = [];
    for (const item of items) {
      const product = productById.get(item.product_id);
      const { rows: itemRows } = await client.query(
        `INSERT INTO prescription_items
           (company_id, prescription_id, product_id, product_name,
            prescribed_quantity, dosage_instructions)
         VALUES ($1,$2,$3,$4,$5,$6)
         RETURNING id`,
        [
          companyId,
          prescription.id,
          item.product_id,
          product.name,
          Number(item.prescribed_quantity),
          item.dosage_instructions || null,
        ]
      );
      savedItems.push({
        id: itemRows[0]?.id,
        product_id: item.product_id,
        product_name: product.name,
        prescribed_quantity: Number(item.prescribed_quantity),
        dispensed_quantity: 0,
        remaining_quantity: Number(item.prescribed_quantity),
        dosage_instructions: item.dosage_instructions || null,
      });
    }
    return { ...prescription, items: savedItems };
  });
}

async function cancelPrescription(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    const { rows } = await client.query(
      `UPDATE prescriptions
          SET status='cancelled', updated_by=$3, updated_at=now()
        WHERE id=$1 AND company_id=$2 AND status='active'
        RETURNING id, status`,
      [id, companyId, userId]
    );
    if (!rows.length) throw new ApiError(404, 'الوصفة غير موجودة أو ملغاة مسبقًا');
    return rows[0];
  });
}

// ═══════════════════════════════════════════════════════════════
// الاستيراد والمراجعة
// ═══════════════════════════════════════════════════════════════
async function ingest(companyId, userId, { globalProductId = null, minSimilarity = 0.45 } = {}) {
  return runInTx(companyId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT public.fn_pharma_ingest_global_interactions($1::uuid, $2::real) AS result`,
      [globalProductId, minSimilarity]);
    return rows[0].result;
  });
}

async function listUnresolved(companyId, filters = {}) {
  const cond = ['u.status = $1'];
  const params = [filters.status || 'pending'];
  if (filters.search) {
    params.push(`%${String(filters.search).trim()}%`);
    cond.push(`(u.raw_name ILIKE $${params.length} OR gp.name ILIKE $${params.length})`);
  }
  const limit = Math.min(Number(filters.limit) || 50, 200);
  const { rows } = await pool.query(
    `SELECT u.*, gp.name AS product_name, gp.active_ingredient,
            i.display_name AS best_guess_name
       FROM pharma_unresolved_interactions u
       JOIN global_products gp ON gp.id = u.global_product_id
       LEFT JOIN pharma_ingredients i ON i.id = u.best_guess_ingredient_id
      WHERE ${cond.join(' AND ')}
      ORDER BY u.created_at DESC LIMIT ${limit}`, params);
  return rows;
}

async function resolveUnresolved(companyId, userId, id, { ingredient_id, ignore = false }) {
  return runInTx(companyId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT * FROM pharma_unresolved_interactions WHERE id=$1 FOR UPDATE`, [id]);
    if (!rows.length) throw new ApiError(404, 'السجل غير موجود');
    const u = rows[0];
    if (u.status !== 'pending') throw new ApiError(400, 'تمت معالجة هذا السجل مسبقاً');

    if (ignore) {
      await client.query(
        `UPDATE pharma_unresolved_interactions
            SET status='ignored', resolved_by=$2, resolved_at=now() WHERE id=$1`, [id, userId]);
      return { ignored: true };
    }
    if (!ingredient_id) throw new ApiError(400, 'ingredient_id مطلوب');

    await client.query(
      `UPDATE pharma_unresolved_interactions
          SET status='resolved', resolved_ingredient_id=$2, resolved_by=$3, resolved_at=now()
        WHERE id=$1`, [id, ingredient_id, userId]);

    // إعادة استيراد هذا المنتج فقط لتوليد القاعدة
    const { rows: r } = await client.query(
      `SELECT public.fn_pharma_ingest_global_interactions($1::uuid, 0.99::real) AS result`,
      [u.global_product_id]);
    return { resolved: true, ingest: r[0].result };
  });
}

async function listRules(companyId, filters = {}) {
  const cond = ['r.is_active = true'];
  const params = [];
  if (filters.severity) { params.push(filters.severity); cond.push(`r.severity = $${params.length}`); }
  if (filters.search) {
    params.push(`%${String(filters.search).trim()}%`);
    cond.push(`(ia.display_name ILIKE $${params.length} OR ib.display_name ILIKE $${params.length})`);
  }
  const { rows } = await pool.query(
    `SELECT r.*, ia.display_name AS ingredient_a, ib.display_name AS ingredient_b
       FROM pharma_interaction_rules r
       LEFT JOIN pharma_ingredients ia ON ia.id = r.ingredient_a_id
       LEFT JOIN pharma_ingredients ib ON ib.id = r.ingredient_b_id
      WHERE ${cond.join(' AND ')}
      ORDER BY public.fn_pharma_sev_rank(r.severity) DESC, r.updated_at DESC
      LIMIT ${Math.min(Number(filters.limit) || 50, 200)}`, params);
  return rows;
}

async function listChecks(companyId, filters = {}) {
  const cond = ['company_id = $1'];
  const params = [companyId];
  if (filters.decision) { params.push(filters.decision); cond.push(`decision = $${params.length}`); }
  if (filters.source_type) { params.push(filters.source_type); cond.push(`source_type = $${params.length}`); }
  const { rows } = await pool.query(
    `SELECT c.*, u.name AS performed_by_name, o.name AS overridden_by_name
       FROM pharma_safety_checks c
       LEFT JOIN users u ON u.id = c.performed_by
       LEFT JOIN users o ON o.id = c.overridden_by
      WHERE ${cond.join(' AND ')}
      ORDER BY c.performed_at DESC LIMIT ${Math.min(Number(filters.limit) || 50, 200)}`, params);
  return rows;
}

async function searchIngredients(companyId, q) {
  const n = String(q || '').trim();
  if (n.length < 2) return [];
  const { rows } = await pool.query(
    `SELECT id, display_name, display_name_ar, atc_codes,
            similarity(canonical_name, public.fn_pharma_norm($1)) AS score
       FROM pharma_ingredients
      WHERE canonical_name % public.fn_pharma_norm($1)
         OR aliases_text ILIKE '%' || public.fn_pharma_norm($1) || '%'
      ORDER BY score DESC LIMIT 20`, [n]);
  return rows;
}

module.exports = {
  check, checkForTransaction, ingest,
  getPatientProfile, savePatientProfile, listPrescriptions, createPrescription, cancelPrescription,
  listUnresolved, resolveUnresolved, listRules, listChecks, searchIngredients,
};