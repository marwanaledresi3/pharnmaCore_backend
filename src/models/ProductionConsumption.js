// models/ProductionConsumption.js
const { pool } = require('../config/pool');

class ProductionConsumption {
  /**
   * جلب مستندات صرف وإرجاع المواد الخام مع دعم الفلترة حسب أمر الإنتاج، النوع، الحالة، المستودع، ونطاق التاريخ
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['pc.company_id = $1'];
    const params = [companyId];

    if (filters.production_order_id) {
      params.push(filters.production_order_id);
      conditions.push(`pc.production_order_id = $${params.length}`);
    }

    if (filters.consumption_type) {
      params.push(filters.consumption_type);
      conditions.push(`pc.consumption_type = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`pc.status = $${params.length}`);
    }

    if (filters.warehouse_id) {
      params.push(filters.warehouse_id);
      conditions.push(`pc.warehouse_id = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`pc.consumption_date >= $${params.length}::date`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`pc.consumption_date <= $${params.length}::date`);
    }

    if (filters.search) {
      params.push(`%${filters.search}%`);
      conditions.push(`(pc.consumption_number ILIKE $${params.length} OR po.order_number ILIKE $${params.length})`);
    }

    const { rows } = await client.query(
      `SELECT
         pc.*,
         po.order_number AS production_order_number,
         po.status AS production_order_status,
         prod.name AS finished_product_name,
         w.name AS warehouse_name,
         je.entry_number AS journal_entry_number,
         u_created.name AS created_by_name,
         u_posted.name AS posted_by_name,
         COALESCE(agg.items_count, 0)::int AS items_count,
         COALESCE(agg.total_cost, 0) AS total_cost
       FROM production_consumptions pc
       JOIN production_orders po
         ON po.id = pc.production_order_id
        AND po.company_id = pc.company_id
       LEFT JOIN products prod
         ON prod.id = po.product_id
        AND prod.company_id = po.company_id
       LEFT JOIN warehouses w
         ON w.id = pc.warehouse_id
        AND w.company_id = pc.company_id
       LEFT JOIN journal_entries je
         ON je.id = pc.journal_entry_id
        AND je.company_id = pc.company_id
       LEFT JOIN users u_created
         ON u_created.id = pc.created_by
       LEFT JOIN users u_posted
         ON u_posted.id = pc.posted_by
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS items_count,
           COALESCE(SUM(pci.total_cost), 0) AS total_cost
         FROM production_consumption_items pci
         WHERE pci.consumption_id = pc.id
           AND pci.company_id = pc.company_id
       ) agg ON true
       WHERE ${conditions.join(' AND ')}
       ORDER BY pc.consumption_date DESC, pc.created_at DESC`,
      params
    );

    return rows;
  }

  /**
   * جلب مستند صرف/إرجاع محدد بالمعرّف مع تفاصيل أمر الإنتاج والمستودع وبنود المواد
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         pc.*,
         po.order_number AS production_order_number,
         po.status AS production_order_status,
         po.product_id AS finished_product_id,
         prod.name AS finished_product_name,
         w.name AS warehouse_name,
         je.entry_number AS journal_entry_number,
         u_created.name AS created_by_name,
         u_posted.name AS posted_by_name
       FROM production_consumptions pc
       JOIN production_orders po
         ON po.id = pc.production_order_id
        AND po.company_id = pc.company_id
       LEFT JOIN products prod
         ON prod.id = po.product_id
        AND prod.company_id = po.company_id
       LEFT JOIN warehouses w
         ON w.id = pc.warehouse_id
        AND w.company_id = pc.company_id
       LEFT JOIN journal_entries je
         ON je.id = pc.journal_entry_id
        AND je.company_id = pc.company_id
       LEFT JOIN users u_created
         ON u_created.id = pc.created_by
       LEFT JOIN users u_posted
         ON u_posted.id = pc.posted_by
       WHERE pc.id = $1 AND pc.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const consumption = rows[0] || null;
    if (!consumption) return null;

    consumption.items = await this.listItems(companyId, id, client);
    consumption.total_cost = consumption.items.reduce(
      (sum, item) => sum + Number(item.total_cost || 0),
      0
    );

    return consumption;
  }

  /**
   * جلب مستند صرف/إرجاع برقم المستند داخل الشركة
   */
  static async findByNumber(companyId, consumptionNumber, client = pool) {
    const { rows } = await client.query(
      `SELECT pc.*
       FROM production_consumptions pc
       WHERE pc.company_id = $1
         AND pc.consumption_number = $2
       LIMIT 1`,
      [companyId, consumptionNumber]
    );

    return rows[0] || null;
  }

  /**
   * جلب بنود مستند صرف/إرجاع محدد مع بيانات الصنف والدفعة والوحدة
   */
  static async listItems(companyId, consumptionId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         pci.*,
         p.sku AS product_sku,
         p.name AS product_name,
         pb.batch_number,
         pb.expiry_date,
         u.name AS unit_name,
         pom.required_quantity,
         pom.issued_quantity,
         pom.returned_quantity
       FROM production_consumption_items pci
       JOIN products p
         ON p.id = pci.product_id
        AND p.company_id = pci.company_id
       LEFT JOIN product_batches pb
         ON pb.id = pci.batch_id
        AND pb.company_id = pci.company_id
       LEFT JOIN units u
         ON u.id = pci.unit_id
       LEFT JOIN production_order_materials pom
         ON pom.id = pci.order_material_id
        AND pom.company_id = pci.company_id
       WHERE pci.company_id = $1
         AND pci.consumption_id = $2
       ORDER BY pci.id ASC`,
      [companyId, consumptionId]
    );

    return rows;
  }

  /**
   * إنشاء مستند صرف أو إرجاع مواد خام بحالة مسودة (draft) مع بنوده
   */
  static async create(companyId, payload, client = pool) {
    const {
      consumption_number,
      production_order_id,
      consumption_type = 'issue',
      consumption_date = null,
      warehouse_id,
      notes = null,
      created_by = null,
      items = [],
    } = payload;

    const { rows } = await client.query(
      `INSERT INTO production_consumptions (
         company_id,
         consumption_number,
         production_order_id,
         consumption_type,
         consumption_date,
         warehouse_id,
         status,
         notes,
         created_by
       )
       VALUES ($1, $2, $3, $4, COALESCE($5::date, CURRENT_DATE), $6, 'draft', $7, $8)
       RETURNING *`,
      [
        companyId,
        consumption_number,
        production_order_id,
        consumption_type,
        consumption_date,
        warehouse_id,
        notes,
        created_by,
      ]
    );

    const created = rows[0];

    if (items.length > 0) {
      await this.replaceItems(companyId, created.id, items, client);
    }

    return this.findById(companyId, created.id, client);
  }

  /**
   * تحديث بيانات مستند صرف/إرجاع في حالة المسودة (draft) فقط
   */
  static async updateDraft(companyId, id, payload = {}, client = pool) {
    const fields = [];
    const params = [];

    if (payload.consumption_type !== undefined) {
      params.push(payload.consumption_type);
      fields.push(`consumption_type = $${params.length}`);
    }
    if (payload.consumption_date !== undefined) {
      params.push(payload.consumption_date);
      fields.push(`consumption_date = $${params.length}::date`);
    }
    if (payload.warehouse_id !== undefined) {
      params.push(payload.warehouse_id);
      fields.push(`warehouse_id = $${params.length}`);
    }
    if (payload.notes !== undefined) {
      params.push(payload.notes);
      fields.push(`notes = $${params.length}`);
    }

    if (fields.length > 0) {
      params.push(id, companyId);
      const { rows } = await client.query(
        `UPDATE production_consumptions
            SET ${fields.join(', ')}, updated_at = NOW()
          WHERE id = $${params.length - 1}
            AND company_id = $${params.length}
            AND status = 'draft'
          RETURNING *`,
        params
      );

      if (!rows[0]) return null;
    } else {
      const existing = await this.findById(companyId, id, client);
      if (!existing || existing.status !== 'draft') return null;
    }

    if (Array.isArray(payload.items)) {
      await this.replaceItems(companyId, id, payload.items, client);
    }

    return this.findById(companyId, id, client);
  }

  /**
   * استبدال بنود مستند المسودة بالكامل
   */
  static async replaceItems(companyId, consumptionId, items = [], client = pool) {
    await client.query(
      `DELETE FROM production_consumption_items
       WHERE company_id = $1
         AND consumption_id = $2`,
      [companyId, consumptionId]
    );

    if (!items.length) return [];

    const inserted = [];
    for (const item of items) {
      const conversionFactor = Number(item.conversion_factor ?? 1);
      const quantity = Number(item.quantity);
      const baseQuantity =
        item.base_quantity !== undefined && item.base_quantity !== null
          ? Number(item.base_quantity)
          : Number((quantity * conversionFactor).toFixed(3));
      const unitCost = Number(item.unit_cost ?? 0);
      const totalCost =
        item.total_cost !== undefined && item.total_cost !== null
          ? Number(item.total_cost)
          : Number((baseQuantity * unitCost).toFixed(2));

      const { rows } = await client.query(
        `INSERT INTO production_consumption_items (
           company_id,
           consumption_id,
           order_material_id,
           product_id,
           batch_id,
           unit_id,
           conversion_factor,
           quantity,
           base_quantity,
           unit_cost,
           total_cost
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING *`,
        [
          companyId,
          consumptionId,
          item.order_material_id || null,
          item.product_id,
          item.batch_id || null,
          item.unit_id || null,
          conversionFactor,
          quantity,
          baseQuantity,
          unitCost,
          totalCost,
        ]
      );
      inserted.push(rows[0]);
    }

    return inserted;
  }

  /**
   * ترحيل مستند الصرف/الإرجاع عبر الإجراء المخزّن fn_post_production_consumption
   * (يفضل استدعاؤه داخل معاملة BEGIN / COMMIT)
   */
  static async post(companyId, id, actorId = null, client = pool) {
    const existing = await this.findById(companyId, id, client);
    if (!existing) return null;

    const { rows } = await client.query(
      `SELECT public.fn_post_production_consumption($1, $2) AS journal_entry_id`,
      [id, actorId]
    );

    const posted = await this.findById(companyId, id, client);
    if (posted) {
      posted.journal_entry_id = rows[0]?.journal_entry_id || posted.journal_entry_id;
    }
    return posted;
  }

  /**
   * إلغاء مستند صرف/إرجاع في حالة المسودة (draft) فقط
   */
  static async cancel(companyId, id, notes = null, client = pool) {
    const { rows } = await client.query(
      `UPDATE production_consumptions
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
   * حذف مستند صرف/إرجاع في حالة المسودة (draft) فقط
   */
  static async removeDraft(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM production_consumptions
        WHERE id = $1
          AND company_id = $2
          AND status = 'draft'
        RETURNING id`,
      [id, companyId]
    );

    return Boolean(rows[0]);
  }
}

module.exports = ProductionConsumption;