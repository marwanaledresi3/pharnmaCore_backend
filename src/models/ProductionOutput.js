// models/ProductionOutput.js
const { pool } = require('../config/pool');

const VALID_OUTPUT_TYPES = ['finished_good', 'by_product', 'scrap'];
const VALID_QC_STATUSES = ['not_required', 'pending', 'passed', 'failed'];
const VALID_STATUSES = ['draft', 'posted', 'cancelled'];

class ProductionOutput {
  /**
   * جلب مستندات توريد الإنتاج والهالك مع دعم الفلترة حسب أمر الإنتاج، المنتج، النوع، حالة الفحص، الحالة، المستودع، ونطاق التاريخ
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['po_out.company_id = $1'];
    const params = [companyId];

    if (filters.production_order_id) {
      params.push(filters.production_order_id);
      conditions.push(`po_out.production_order_id = $${params.length}`);
    }

    if (filters.product_id) {
      params.push(filters.product_id);
      conditions.push(`po_out.product_id = $${params.length}`);
    }

    if (filters.output_type) {
      params.push(filters.output_type);
      conditions.push(`po_out.output_type = $${params.length}`);
    }

    if (filters.qc_status) {
      params.push(filters.qc_status);
      conditions.push(`po_out.qc_status = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`po_out.status = $${params.length}`);
    }

    if (Array.isArray(filters.statuses) && filters.statuses.length > 0) {
      params.push(filters.statuses);
      conditions.push(`po_out.status = ANY($${params.length}::text[])`);
    }

    if (filters.warehouse_id) {
      params.push(filters.warehouse_id);
      conditions.push(`po_out.warehouse_id = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`po_out.output_date >= $${params.length}::date`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`po_out.output_date <= $${params.length}::date`);
    }

    if (filters.search) {
      params.push(`%${filters.search}%`);
      conditions.push(
        `(po_out.output_number ILIKE $${params.length} OR prod.order_number ILIKE $${params.length} OR p.name ILIKE $${params.length} OR COALESCE(po_out.batch_number, '') ILIKE $${params.length})`
      );
    }

    const { rows } = await client.query(
      `SELECT
         po_out.*,
         prod.order_number AS production_order_number,
         prod.status AS production_order_status,
         p.sku AS product_sku,
         p.name AS product_name,
         w.name AS warehouse_name,
         pb.batch_number AS linked_batch_number,
         pb.expiry_date AS linked_batch_expiry_date,
         u.name AS unit_name,
         je.entry_number AS journal_entry_number,
         u_created.name AS created_by_name,
         u_posted.name AS posted_by_name
       FROM production_outputs po_out
       JOIN production_orders prod
         ON prod.id = po_out.production_order_id
        AND prod.company_id = po_out.company_id
       JOIN products p
         ON p.id = po_out.product_id
        AND p.company_id = po_out.company_id
       LEFT JOIN warehouses w
         ON w.id = po_out.warehouse_id
        AND w.company_id = po_out.company_id
       LEFT JOIN product_batches pb
         ON pb.id = po_out.batch_id
        AND pb.company_id = po_out.company_id
       LEFT JOIN units u
         ON u.id = po_out.unit_id
       LEFT JOIN journal_entries je
         ON je.id = po_out.journal_entry_id
        AND je.company_id = po_out.company_id
       LEFT JOIN users u_created
         ON u_created.id = po_out.created_by
       LEFT JOIN users u_posted
         ON u_posted.id = po_out.posted_by
       WHERE ${conditions.join(' AND ')}
       ORDER BY po_out.output_date DESC, po_out.created_at DESC`,
      params
    );

    return rows;
  }

  /**
   * جلب مستند توريد إنتاج/هالك محدد بالمعرّف مع تفاصيل أمر الإنتاج والصنف والمستودع والدفعة والقيد
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         po_out.*,
         prod.order_number AS production_order_number,
         prod.status AS production_order_status,
         prod.planned_quantity AS order_planned_quantity,
         prod.produced_quantity AS order_produced_quantity,
         p.sku AS product_sku,
         p.name AS product_name,
         p.track_batches AS product_track_batches,
         p.track_expiry AS product_track_expiry,
         w.name AS warehouse_name,
         pb.batch_number AS linked_batch_number,
         pb.expiry_date AS linked_batch_expiry_date,
         u.name AS unit_name,
         je.entry_number AS journal_entry_number,
         u_created.name AS created_by_name,
         u_posted.name AS posted_by_name
       FROM production_outputs po_out
       JOIN production_orders prod
         ON prod.id = po_out.production_order_id
        AND prod.company_id = po_out.company_id
       JOIN products p
         ON p.id = po_out.product_id
        AND p.company_id = po_out.company_id
       LEFT JOIN warehouses w
         ON w.id = po_out.warehouse_id
        AND w.company_id = po_out.company_id
       LEFT JOIN product_batches pb
         ON pb.id = po_out.batch_id
        AND pb.company_id = po_out.company_id
       LEFT JOIN units u
         ON u.id = po_out.unit_id
       LEFT JOIN journal_entries je
         ON je.id = po_out.journal_entry_id
        AND je.company_id = po_out.company_id
       LEFT JOIN users u_created
         ON u_created.id = po_out.created_by
       LEFT JOIN users u_posted
         ON u_posted.id = po_out.posted_by
       WHERE po_out.id = $1 AND po_out.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * جلب مستند توريد برقم المستند داخل الشركة
   */
  static async findByNumber(companyId, outputNumber, client = pool) {
    const { rows } = await client.query(
      `SELECT po_out.*
       FROM production_outputs po_out
       WHERE po_out.company_id = $1
         AND po_out.output_number = $2
       LIMIT 1`,
      [companyId, outputNumber]
    );

    return rows[0] || null;
  }

  /**
   * إنشاء مستند توريد منتج تام أو منتج ثانوي أو هالك بحالة مسودة (draft)
   */
  static async create(companyId, payload, client = pool) {
    const {
      output_number,
      production_order_id,
      output_type = 'finished_good',
      output_date = null,
      product_id,
      warehouse_id,
      batch_id = null,
      batch_number = null,
      expiry_date = null,
      unit_id = null,
      conversion_factor = 1,
      quantity,
      base_quantity = null,
      unit_cost = 0,
      total_cost = null,
      qc_status = 'not_required',
      notes = null,
      created_by = null,
    } = payload;

    const conv = Number(conversion_factor ?? 1);
    const qty = Number(quantity);
    const computedBaseQty =
      base_quantity !== undefined && base_quantity !== null
        ? Number(base_quantity)
        : Number((qty * conv).toFixed(3));
    const parsedUnitCost = Number(unit_cost ?? 0);
    const computedTotalCost =
      total_cost !== undefined && total_cost !== null
        ? Number(total_cost)
        : Number((computedBaseQty * parsedUnitCost).toFixed(2));

    const { rows } = await client.query(
      `INSERT INTO production_outputs (
         company_id,
         output_number,
         production_order_id,
         output_type,
         output_date,
         product_id,
         warehouse_id,
         batch_id,
         batch_number,
         expiry_date,
         unit_id,
         conversion_factor,
         quantity,
         base_quantity,
         unit_cost,
         total_cost,
         qc_status,
         status,
         notes,
         created_by
       )
       VALUES (
         $1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6, $7, $8, $9, $10::date,
         $11, $12, $13, $14, $15, $16, $17, 'draft', $18, $19
       )
       RETURNING *`,
      [
        companyId,
        output_number,
        production_order_id,
        output_type,
        output_date,
        product_id,
        warehouse_id,
        batch_id,
        batch_number,
        expiry_date,
        unit_id,
        conv,
        qty,
        computedBaseQty,
        parsedUnitCost,
        computedTotalCost,
        qc_status,
        notes,
        created_by,
      ]
    );

    return this.findById(companyId, rows[0].id, client);
  }

  /**
   * تحديث مستند توريد في حالة المسودة (draft) فقط
   */
  static async updateDraft(companyId, id, payload = {}, client = pool) {
    const existing = await this.findById(companyId, id, client);
    if (!existing || existing.status !== 'draft') return null;

    const conv =
      payload.conversion_factor !== undefined
        ? Number(payload.conversion_factor)
        : Number(existing.conversion_factor);
    const qty =
      payload.quantity !== undefined
        ? Number(payload.quantity)
        : Number(existing.quantity);

    let nextBaseQty =
      payload.base_quantity !== undefined && payload.base_quantity !== null
        ? Number(payload.base_quantity)
        : existing.base_quantity !== null
          ? Number(existing.base_quantity)
          : Number((qty * conv).toFixed(3));

    if (
      payload.base_quantity === undefined &&
      (payload.quantity !== undefined || payload.conversion_factor !== undefined)
    ) {
      nextBaseQty = Number((qty * conv).toFixed(3));
    }

    const nextUnitCost =
      payload.unit_cost !== undefined
        ? Number(payload.unit_cost)
        : Number(existing.unit_cost ?? 0);

    let nextTotalCost =
      payload.total_cost !== undefined && payload.total_cost !== null
        ? Number(payload.total_cost)
        : existing.total_cost !== null
          ? Number(existing.total_cost)
          : Number((nextBaseQty * nextUnitCost).toFixed(2));

    if (
      payload.total_cost === undefined &&
      (payload.unit_cost !== undefined ||
        payload.quantity !== undefined ||
        payload.conversion_factor !== undefined ||
        payload.base_quantity !== undefined)
    ) {
      nextTotalCost = Number((nextBaseQty * nextUnitCost).toFixed(2));
    }

    const fields = [];
    const params = [];

    const mapField = (key, column, cast = '') => {
      if (payload[key] !== undefined) {
        params.push(payload[key]);
        fields.push(`${column} = $${params.length}${cast}`);
      }
    };

    mapField('output_type', 'output_type');
    mapField('output_date', 'output_date', '::date');
    mapField('product_id', 'product_id');
    mapField('warehouse_id', 'warehouse_id');
    mapField('batch_id', 'batch_id');
    mapField('batch_number', 'batch_number');
    mapField('expiry_date', 'expiry_date', '::date');
    mapField('unit_id', 'unit_id');
    mapField('qc_status', 'qc_status');
    mapField('notes', 'notes');

    params.push(conv);
    fields.push(`conversion_factor = $${params.length}`);

    params.push(qty);
    fields.push(`quantity = $${params.length}`);

    params.push(nextBaseQty);
    fields.push(`base_quantity = $${params.length}`);

    params.push(nextUnitCost);
    fields.push(`unit_cost = $${params.length}`);

    params.push(nextTotalCost);
    fields.push(`total_cost = $${params.length}`);

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE production_outputs
          SET ${fields.join(', ')}, updated_at = NOW()
        WHERE id = $${params.length - 1}
          AND company_id = $${params.length}
          AND status = 'draft'
        RETURNING *`,
      params
    );

    if (!rows[0]) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * تحديث حالة فحص الجودة (qc_status) لمستند توريد
   */
  static async updateQcStatus(companyId, id, qcStatus, notes = null, client = pool) {
    const params = [qcStatus];
    const sets = ['qc_status = $1', 'updated_at = NOW()'];

    if (notes !== undefined && notes !== null) {
      params.push(notes);
      sets.push(`notes = $${params.length}`);
    }

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE production_outputs
          SET ${sets.join(', ')}
        WHERE id = $${params.length - 1}
          AND company_id = $${params.length}
          AND status <> 'cancelled'
        RETURNING *`,
      params
    );

    if (!rows[0]) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * ترحيل مستند التوريد عبر الإجراء المخزّن fn_post_production_output
   * (يُفضّل استدعاؤه داخل معاملة BEGIN / COMMIT)
   */
  static async post(companyId, id, actorId = null, client = pool) {
    const existing = await this.findById(companyId, id, client);
    if (!existing) return null;

    const { rows } = await client.query(
      `SELECT public.fn_post_production_output($1, $2) AS journal_entry_id`,
      [id, actorId]
    );

    const posted = await this.findById(companyId, id, client);
    if (posted) {
      posted.journal_entry_id = rows[0]?.journal_entry_id || posted.journal_entry_id;
    }
    return posted;
  }

  /**
   * إلغاء مستند توريد في حالة المسودة (draft) فقط
   */
  static async cancel(companyId, id, notes = null, client = pool) {
    const { rows } = await client.query(
      `UPDATE production_outputs
          SET status = 'cancelled',
              notes = COALESCE($1, notes),
              updated_at = NOW()
        WHERE id = $2
          AND company_id = $3
          AND status = 'draft'
        RETURNING *`,
      [notes, id, companyId]
    );

    return rows[0] || null;
  }

  /**
   * حذف مستند توريد في حالة المسودة (draft) فقط
   */
  static async removeDraft(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM production_outputs
        WHERE id = $1
          AND company_id = $2
          AND status = 'draft'
        RETURNING id`,
      [id, companyId]
    );

    return Boolean(rows[0]);
  }
}

module.exports = ProductionOutput;
module.exports.VALID_OUTPUT_TYPES = VALID_OUTPUT_TYPES;
module.exports.VALID_QC_STATUSES = VALID_QC_STATUSES;
module.exports.VALID_STATUSES = VALID_STATUSES;