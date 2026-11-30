// models/Bom.js
const { pool } = require('../config/pool');

const VALID_BOM_TYPES = ['manufacture', 'assembly', 'disassembly', 'subcontract'];
const VALID_BOM_STATUSES = [
  'draft',
  'pending_approval',
  'active',
  'returned_for_edit',
  'rejected',
  'archived',
];
const VALID_ISSUE_METHODS = ['manual', 'backflush'];

class Bom {
  /**
   * جلب قوائم المواد (BOM) مع دعم الفلترة حسب المنتج، النوع، الحالة، التفعيل، الافتراضي، والبحث
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['b.company_id = $1'];
    const params = [companyId];

    if (filters.product_id) {
      params.push(filters.product_id);
      conditions.push(`b.product_id = $${params.length}`);
    }

    if (filters.bom_type) {
      params.push(filters.bom_type);
      conditions.push(`b.bom_type = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`b.status = $${params.length}`);
    }

    if (Array.isArray(filters.statuses) && filters.statuses.length > 0) {
      params.push(filters.statuses);
      conditions.push(`b.status = ANY($${params.length}::text[])`);
    }

    if (filters.is_active !== undefined) {
      params.push(Boolean(filters.is_active));
      conditions.push(`b.is_active = $${params.length}`);
    }

    if (filters.is_default !== undefined) {
      params.push(Boolean(filters.is_default));
      conditions.push(`b.is_default = $${params.length}`);
    }

    if (filters.default_work_center_id) {
      params.push(filters.default_work_center_id);
      conditions.push(`b.default_work_center_id = $${params.length}`);
    }

    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(
        `(b.bom_number ILIKE $${p} OR COALESCE(b.code, '') ILIKE $${p} OR COALESCE(b.name, '') ILIKE $${p} OR p.name ILIKE $${p} OR COALESCE(p.sku, '') ILIKE $${p})`
      );
    }

    const { rows } = await client.query(
      `SELECT
         b.*,
         p.sku AS product_sku,
         p.name AS product_name,
         u.name AS output_unit_name,
         wc.code AS default_work_center_code,
         wc.name AS default_work_center_name,
         u_created.name AS created_by_name,
         u_approved.name AS approved_by_name,
         COALESCE(item_agg.items_count, 0)::int AS items_count,
         COALESCE(op_agg.operations_count, 0)::int AS operations_count
       FROM boms b
       JOIN products p
         ON p.id = b.product_id
        AND p.company_id = b.company_id
       LEFT JOIN units u
         ON u.id = b.output_unit_id
       LEFT JOIN work_centers wc
         ON wc.id = b.default_work_center_id
        AND wc.company_id = b.company_id
       LEFT JOIN users u_created
         ON u_created.id = b.created_by
       LEFT JOIN users u_approved
         ON u_approved.id = b.approved_by
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS items_count
         FROM bom_items bi
         WHERE bi.bom_id = b.id
           AND bi.company_id = b.company_id
       ) item_agg ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS operations_count
         FROM bom_operations bo
         WHERE bo.bom_id = b.id
           AND bo.company_id = b.company_id
       ) op_agg ON true
       WHERE ${conditions.join(' AND ')}
       ORDER BY b.is_default DESC, b.version DESC, b.created_at DESC`,
      params
    );

    return rows;
  }

  /**
   * جلب قائمة مواد محددة بالمعرّف مع بنود المكونات (bom_items) والعمليات إن وجدت
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         b.*,
         p.sku AS product_sku,
         p.name AS product_name,
         u.name AS output_unit_name,
         wc.code AS default_work_center_code,
         wc.name AS default_work_center_name,
         u_created.name AS created_by_name,
         u_approved.name AS approved_by_name
       FROM boms b
       JOIN products p
         ON p.id = b.product_id
        AND p.company_id = b.company_id
       LEFT JOIN units u
         ON u.id = b.output_unit_id
       LEFT JOIN work_centers wc
         ON wc.id = b.default_work_center_id
        AND wc.company_id = b.company_id
       LEFT JOIN users u_created
         ON u_created.id = b.created_by
       LEFT JOIN users u_approved
         ON u_approved.id = b.approved_by
       WHERE b.id = $1 AND b.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const bom = rows[0] || null;
    if (!bom) return null;

    bom.items = await this.listItems(companyId, id, client);
    return bom;
  }

  /**
   * جلب قائمة مواد برقم BOM داخل الشركة
   */
  static async findByNumber(companyId, bomNumber, client = pool) {
    const { rows } = await client.query(
      `SELECT b.*
       FROM boms b
       WHERE b.company_id = $1
         AND b.bom_number = $2
       LIMIT 1`,
      [companyId, bomNumber]
    );

    return rows[0] || null;
  }

  /**
   * جلب القائمة الافتراضية النشطة لمنتج معين داخل الشركة
   */
  static async findDefaultActiveForProduct(companyId, productId, client = pool) {
    const { rows } = await client.query(
      `SELECT b.*
       FROM boms b
       WHERE b.company_id = $1
         AND b.product_id = $2
         AND b.is_default = true
         AND b.status = 'active'
         AND b.is_active = true
       LIMIT 1`,
      [companyId, productId]
    );

    const bom = rows[0] || null;
    if (!bom) return null;

    bom.items = await this.listItems(companyId, bom.id, client);
    return bom;
  }

  /**
   * جلب بنود المكونات (bom_items) الخاصة بقائمة مواد محددة
   */
  static async listItems(companyId, bomId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         bi.*,
         p.sku AS component_sku,
         p.name AS component_name,
         p.item_type AS component_item_type,
         p.cost_price AS component_cost_price,
         p.standard_cost AS component_standard_cost,
         p.track_batches,
         p.track_expiry,
         u.name AS unit_name,
         ROUND(
           bi.quantity * (1 + (COALESCE(bi.scrap_percent, 0) / 100.0)) * COALESCE(bi.conversion_factor, 1),
           4
         ) AS effective_base_quantity
       FROM bom_items bi
       JOIN products p
         ON p.id = bi.component_product_id
        AND p.company_id = bi.company_id
       LEFT JOIN units u
         ON u.id = bi.unit_id
       WHERE bi.company_id = $1
         AND bi.bom_id = $2
       ORDER BY bi.sort_order ASC, bi.id ASC`,
      [companyId, bomId]
    );

    return rows;
  }

  /**
   * إنشاء قائمة مواد جديدة مع إمكانية إضافة بنود المكونات (bom_items)
   */
  static async create(companyId, payload, client = pool) {
    const {
      bom_number,
      code = null,
      name = null,
      product_id,
      variant_name = null,
      version = 1,
      output_quantity = 1,
      output_unit_id = null,
      unit = null,
      conversion_factor = 1,
      default_work_center_id = null,
      scrap_percent = 0,
      bom_type = 'manufacture',
      status = 'draft',
      is_default = false,
      is_active = true,
      estimated_material_cost = 0,
      estimated_labor_cost = 0,
      estimated_overhead_cost = 0,
      approval_request_id = null,
      notes = null,
      created_by = null,
      items = [],
    } = payload;

    const { rows } = await client.query(
      `INSERT INTO boms (
         company_id,
         bom_number,
         code,
         name,
         product_id,
         variant_name,
         version,
         output_quantity,
         output_unit_id,
         unit,
         conversion_factor,
         default_work_center_id,
         scrap_percent,
         bom_type,
         status,
         is_default,
         is_active,
         estimated_material_cost,
         estimated_labor_cost,
         estimated_overhead_cost,
         approval_request_id,
         notes,
         created_by
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23
       )
       RETURNING *`,
      [
        companyId,
        bom_number,
        code,
        name,
        product_id,
        variant_name,
        Number(version ?? 1),
        Number(output_quantity ?? 1),
        output_unit_id || null,
        unit || null,
        conversion_factor !== undefined && conversion_factor !== null ? Number(conversion_factor) : 1,
        default_work_center_id || null,
        Number(scrap_percent ?? 0),
        bom_type,
        status,
        Boolean(is_default),
        is_active !== undefined ? Boolean(is_active) : true,
        Number(estimated_material_cost ?? 0),
        Number(estimated_labor_cost ?? 0),
        Number(estimated_overhead_cost ?? 0),
        approval_request_id || null,
        notes,
        created_by || null,
      ]
    );

    const created = rows[0];

    if (Array.isArray(items) && items.length > 0) {
      await this.replaceItems(companyId, created.id, items, client);
    }

    return this.findById(companyId, created.id, client);
  }

  /**
   * تحديث بيانات قائمة المواد (BOM) وبنود المكونات إذا تم تمريرها
   */
  static async update(companyId, id, payload = {}, client = pool) {
    const fields = [];
    const params = [];

    const mapField = (key, column, transform = (v) => v) => {
      if (payload[key] !== undefined) {
        params.push(transform(payload[key]));
        fields.push(`${column} = $${params.length}`);
      }
    };

    mapField('bom_number', 'bom_number', (v) => (v !== null ? String(v).trim() : null));
    mapField('code', 'code', (v) => (v ? String(v).trim() : null));
    mapField('name', 'name', (v) => (v ? String(v).trim() : null));
    mapField('product_id', 'product_id');
    mapField('variant_name', 'variant_name');
    mapField('version', 'version', (v) => Number(v));
    mapField('output_quantity', 'output_quantity', (v) => Number(v));
    mapField('output_unit_id', 'output_unit_id');
    mapField('unit', 'unit');
    mapField('conversion_factor', 'conversion_factor', (v) => (v === null ? null : Number(v)));
    mapField('default_work_center_id', 'default_work_center_id');
    mapField('scrap_percent', 'scrap_percent', (v) => Number(v));
    mapField('bom_type', 'bom_type');
    mapField('status', 'status');
    mapField('is_default', 'is_default', (v) => Boolean(v));
    mapField('is_active', 'is_active', (v) => Boolean(v));
    mapField('estimated_material_cost', 'estimated_material_cost', (v) => Number(v));
    mapField('estimated_labor_cost', 'estimated_labor_cost', (v) => Number(v));
    mapField('estimated_overhead_cost', 'estimated_overhead_cost', (v) => Number(v));
    mapField('approval_request_id', 'approval_request_id');
    mapField('notes', 'notes');

    if (fields.length > 0) {
      params.push(id, companyId);
      const { rows } = await client.query(
        `UPDATE boms
            SET ${fields.join(', ')}, updated_at = NOW()
          WHERE id = $${params.length - 1}
            AND company_id = $${params.length}
          RETURNING *`,
        params
      );

      if (!rows[0]) return null;
    } else {
      const existing = await this.findById(companyId, id, client);
      if (!existing) return null;
    }

    if (Array.isArray(payload.items)) {
      await this.replaceItems(companyId, id, payload.items, client);
    }

    return this.findById(companyId, id, client);
  }

  /**
   * استبدال بنود المكونات (bom_items) الخاصة بقائمة مواد بالكامل
   */
  static async replaceItems(companyId, bomId, items = [], client = pool) {
    await client.query(
      `DELETE FROM bom_items
       WHERE company_id = $1
         AND bom_id = $2`,
      [companyId, bomId]
    );

    if (!Array.isArray(items) || items.length === 0) return [];

    const inserted = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const { rows } = await client.query(
        `INSERT INTO bom_items (
           company_id,
           bom_id,
           component_product_id,
           quantity,
           unit_id,
           unit,
           conversion_factor,
           scrap_percent,
           is_optional,
           issue_method,
           sort_order,
           notes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [
          companyId,
          bomId,
          item.component_product_id,
          Number(item.quantity),
          item.unit_id || null,
          item.unit || null,
          item.conversion_factor !== undefined && item.conversion_factor !== null
            ? Number(item.conversion_factor)
            : 1,
          item.scrap_percent !== undefined && item.scrap_percent !== null
            ? Number(item.scrap_percent)
            : 0,
          Boolean(item.is_optional ?? false),
          item.issue_method || 'manual',
          item.sort_order ?? i + 1,
          item.notes !== undefined ? item.notes : null,
        ]
      );
      inserted.push(rows[0]);
    }

    return inserted;
  }

  /**
   * إضافة بند مكون واحد إلى bom_items
   */
  static async addItem(companyId, bomId, item, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO bom_items (
         company_id,
         bom_id,
         component_product_id,
         quantity,
         unit_id,
         unit,
         conversion_factor,
         scrap_percent,
         is_optional,
         issue_method,
         sort_order,
         notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [
        companyId,
        bomId,
        item.component_product_id,
        Number(item.quantity),
        item.unit_id || null,
        item.unit || null,
        item.conversion_factor !== undefined && item.conversion_factor !== null
          ? Number(item.conversion_factor)
          : 1,
        item.scrap_percent !== undefined && item.scrap_percent !== null
          ? Number(item.scrap_percent)
          : 0,
        Boolean(item.is_optional ?? false),
        item.issue_method || 'manual',
        item.sort_order ?? 1,
        item.notes !== undefined ? item.notes : null,
      ]
    );

    return rows[0];
  }

  /**
   * تحديث بند مكون محدد داخل bom_items
   */
  static async updateItem(companyId, bomId, itemId, payload = {}, client = pool) {
    const fields = [];
    const params = [];

    const mapField = (key, column, transform = (v) => v) => {
      if (payload[key] !== undefined) {
        params.push(transform(payload[key]));
        fields.push(`${column} = $${params.length}`);
      }
    };

    mapField('component_product_id', 'component_product_id');
    mapField('quantity', 'quantity', (v) => Number(v));
    mapField('unit_id', 'unit_id');
    mapField('unit', 'unit');
    mapField('conversion_factor', 'conversion_factor', (v) => Number(v));
    mapField('scrap_percent', 'scrap_percent', (v) => Number(v));
    mapField('is_optional', 'is_optional', (v) => Boolean(v));
    mapField('issue_method', 'issue_method');
    mapField('sort_order', 'sort_order', (v) => Number(v));
    mapField('notes', 'notes');

    if (!fields.length) return null;

    params.push(itemId, bomId, companyId);
    const { rows } = await client.query(
      `UPDATE bom_items
          SET ${fields.join(', ')}
        WHERE id = $${params.length - 2}
          AND bom_id = $${params.length - 1}
          AND company_id = $${params.length}
        RETURNING *`,
      params
    );

    return rows[0] || null;
  }

  /**
   * حذف بند مكون محدد من bom_items
   */
  static async removeItem(companyId, bomId, itemId, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM bom_items
        WHERE id = $1
          AND bom_id = $2
          AND company_id = $3
        RETURNING id`,
      [itemId, bomId, companyId]
    );

    return Boolean(rows[0]);
  }

  /**
   * تعيين قائمة مواد كافتراضية لمنتج معين مع إلغاء الافتراضية عن باقي قوائم نفس المنتج
   */
  static async setDefaultForProduct(companyId, id, client = pool) {
    const { rows: targetRows } = await client.query(
      `SELECT id, product_id
       FROM boms
       WHERE id = $1 AND company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    const target = targetRows[0];
    if (!target) return null;

    await client.query(
      `UPDATE boms
          SET is_default = false,
              updated_at = NOW()
        WHERE company_id = $1
          AND product_id = $2
          AND id <> $3
          AND is_default = true`,
      [companyId, target.product_id, id]
    );

    const { rows } = await client.query(
      `UPDATE boms
          SET is_default = true,
              updated_at = NOW()
        WHERE id = $1
          AND company_id = $2
        RETURNING *`,
      [id, companyId]
    );

    if (!rows[0]) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * حذف قائمة مواد إذا لم تكن مرتبطة بأوامر إنتاج
   */
  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM boms
        WHERE id = $1
          AND company_id = $2
       RETURNING id`,
      [id, companyId]
    );

    return Boolean(rows[0]);
  }

  /**
   * قفل سجل قائمة المواد للتحديث الآمن داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM boms
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * جلب أعلى رقم نسخة لقائمة مواد لمنتج معين
   */
  static async getNextVersion(companyId, productId, client = pool) {
    const { rows } = await client.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_ver
       FROM boms
       WHERE company_id = $1 AND product_id = $2`,
      [companyId, productId]
    );
    return Number(rows[0]?.next_ver || 1);
  }

  /**
   * جلب عمليات التصنيع الخاصة بقائمة المواد
   */
  static async listOperations(companyId, bomId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         bo.*,
         wc.code AS work_center_code,
         wc.name AS work_center_name
       FROM bom_operations bo
       LEFT JOIN work_centers wc
         ON wc.id = bo.work_center_id
        AND wc.company_id = bo.company_id
       WHERE bo.company_id = $1
         AND bo.bom_id = $2
       ORDER BY bo.operation_seq ASC, bo.id ASC`,
      [companyId, bomId]
    );
    return rows;
  }

  /**
   * استبدال عمليات التصنيع الخاصة بقائمة المواد بالكامل
   */
  static async replaceOperations(companyId, bomId, operations = [], client = pool) {
    await client.query(
      `DELETE FROM bom_operations
       WHERE company_id = $1
         AND bom_id = $2`,
      [companyId, bomId]
    );

    if (!Array.isArray(operations) || operations.length === 0) return [];

    const inserted = [];
    for (let i = 0; i < operations.length; i += 1) {
      const op = operations[i];
      const { rows } = await client.query(
        `INSERT INTO bom_operations (
           company_id, bom_id, operation_seq, operation_name, work_center_id,
           setup_minutes, run_minutes_per_unit, labor_cost_per_hour, overhead_cost_per_hour, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [
          companyId,
          bomId,
          op.operation_seq !== undefined ? Number(op.operation_seq) : i + 1,
          String(op.operation_name).trim(),
          op.work_center_id || null,
          Number(op.setup_minutes || 0),
          Number(op.run_minutes_per_unit || 0),
          Number(op.labor_cost_per_hour || 0),
          Number(op.overhead_cost_per_hour || 0),
          op.notes || null,
        ]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  }

  /**
   * حساب وتحديث التكاليف التقديرية من المكونات والعمليات
   */
  static async recalculateCosts(companyId, bomId, outputQuantity, roundFn, client = pool) {
    const matRes = await client.query(
      `SELECT COALESCE(SUM(
         bi.quantity * (1 + (bi.scrap_percent / 100.0)) * bi.conversion_factor * COALESCE(p.cost_price, 0)
       ), 0)::numeric AS material_cost
       FROM bom_items bi
       JOIN products p
         ON p.id = bi.component_product_id
        AND p.company_id = bi.company_id
       WHERE bi.bom_id = $1 AND bi.company_id = $2`,
      [bomId, companyId]
    );

    const opsRes = await client.query(
      `SELECT
         COALESCE(SUM(
           ((bo.setup_minutes + (bo.run_minutes_per_unit * $3)) / 60.0)
           * COALESCE(NULLIF(bo.labor_cost_per_hour, 0), wc.hourly_labor_rate, 0)
         ), 0)::numeric AS labor_cost,
         COALESCE(SUM(
           ((bo.setup_minutes + (bo.run_minutes_per_unit * $3)) / 60.0)
           * COALESCE(NULLIF(bo.overhead_cost_per_hour, 0), wc.hourly_overhead_rate, 0)
         ), 0)::numeric AS overhead_cost
       FROM bom_operations bo
       LEFT JOIN work_centers wc
         ON wc.id = bo.work_center_id
        AND wc.company_id = bo.company_id
       WHERE bo.bom_id = $1 AND bo.company_id = $2`,
      [bomId, companyId, Number(outputQuantity || 1)]
    );

    const materialCost = roundFn(matRes.rows[0]?.material_cost || 0);
    const laborCost = roundFn(opsRes.rows[0]?.labor_cost || 0);
    const overheadCost = roundFn(opsRes.rows[0]?.overhead_cost || 0);

    const { rows } = await client.query(
      `UPDATE boms
          SET estimated_material_cost = $1,
              estimated_labor_cost = $2,
              estimated_overhead_cost = $3,
              updated_at = NOW()
        WHERE id = $4 AND company_id = $5
        RETURNING *`,
      [materialCost, laborCost, overheadCost, bomId, companyId]
    );
    return rows[0] || null;
  }

  /**
   * تفعيل قائمة مواد (واعتمادها) مع إدارة القائمة الافتراضية لنفس المنتج
   */
  static async activate(companyId, bomId, userId, client = pool) {
    const existing = await this.lockById(companyId, bomId, client);
    if (!existing) return null;

    if (existing.is_default) {
      await client.query(
        `UPDATE boms
            SET is_default = FALSE, updated_at = NOW()
          WHERE company_id = $1
            AND product_id = $2
            AND id <> $3
            AND is_default = TRUE
            AND status = 'active'`,
        [companyId, existing.product_id, bomId]
      );
    }

    await client.query(
      `UPDATE boms
          SET status = 'active',
              is_active = TRUE,
              approved_by = $1,
              approved_at = NOW(),
              updated_at = NOW()
        WHERE id = $2 AND company_id = $3`,
      [userId, bomId, companyId]
    );

    return this.findById(companyId, bomId, client);
  }

  /**
   * أرشفة قائمة مواد وإلغاء تفعيلها وافتراضيتها
   */
  static async archive(companyId, bomId, client = pool) {
    const { rows } = await client.query(
      `UPDATE boms
          SET status = 'archived', is_default = FALSE, is_active = FALSE, updated_at = NOW()
        WHERE id = $1 AND company_id = $2
        RETURNING id`,
      [bomId, companyId]
    );
    if (!rows.length) return null;
    return this.findById(companyId, bomId, client);
  }

  /**
   * فحص ما إذا كانت قائمة المواد مرتبطة بأي أمر إنتاج
   */
  static async hasProductionOrders(companyId, bomId, client = pool) {
    const { rows } = await client.query(
      `SELECT 1
       FROM production_orders
       WHERE bom_id = $1 AND company_id = $2
       LIMIT 1`,
      [bomId, companyId]
    );
    return rows.length > 0;
  }
}

module.exports = Bom;
module.exports.VALID_BOM_TYPES = VALID_BOM_TYPES;
module.exports.VALID_BOM_STATUSES = VALID_BOM_STATUSES;
module.exports.VALID_ISSUE_METHODS = VALID_ISSUE_METHODS;