// models/ProductionOrder.js
const { pool } = require('../config/pool');

const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const VALID_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'released',
  'in_progress',
  'completed',
  'closed',
  'returned_for_edit',
  'rejected',
  'cancelled',
];

class ProductionOrder {
  /**
   * جلب أوامر الإنتاج مع دعم الفلترة حسب الحالة، الأولوية، المنتج، قائمة المواد، مركز العمل، المستودع، أمر البيع، ونطاق التاريخ
   */
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['po.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`po.status = $${params.length}`);
    }

    if (Array.isArray(filters.statuses) && filters.statuses.length > 0) {
      params.push(filters.statuses);
      conditions.push(`po.status = ANY($${params.length}::text[])`);
    }

    if (filters.priority) {
      params.push(filters.priority);
      conditions.push(`po.priority = $${params.length}`);
    }

    if (filters.product_id) {
      params.push(filters.product_id);
      conditions.push(`po.product_id = $${params.length}`);
    }

    if (filters.bom_id) {
      params.push(filters.bom_id);
      conditions.push(`po.bom_id = $${params.length}`);
    }

    if (filters.work_center_id) {
      params.push(filters.work_center_id);
      conditions.push(`po.work_center_id = $${params.length}`);
    }

    if (filters.cost_center_id) {
      params.push(filters.cost_center_id);
      conditions.push(`po.cost_center_id = $${params.length}`);
    }

    if (filters.source_warehouse_id) {
      params.push(filters.source_warehouse_id);
      conditions.push(`po.source_warehouse_id = $${params.length}`);
    }

    if (filters.target_warehouse_id) {
      params.push(filters.target_warehouse_id);
      conditions.push(`po.target_warehouse_id = $${params.length}`);
    }

    if (filters.sales_order_id) {
      params.push(filters.sales_order_id);
      conditions.push(`po.sales_order_id = $${params.length}`);
    }

    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`po.order_date >= $${params.length}::date`);
    }

    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`po.order_date <= $${params.length}::date`);
    }

    if (filters.search) {
      params.push(`%${filters.search}%`);
      conditions.push(
        `(po.order_number ILIKE $${params.length} OR p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length})`
      );
    }

    const { rows } = await client.query(
      `SELECT
         po.*,
         p.sku AS product_sku,
         p.name AS product_name,
         b.bom_number,
         b.version AS bom_version,
         wc.name AS work_center_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         sw.name AS source_warehouse_name,
         ww.name AS wip_warehouse_name,
         tw.name AS target_warehouse_name,
         u.name AS unit_name,
         so.order_number AS sales_order_number,
         u_created.name AS created_by_name,
         u_approved.name AS approved_by_name,
         COALESCE(mat_agg.materials_count, 0)::int AS materials_count,
         COALESCE(mat_agg.estimated_material_cost, 0) AS estimated_material_cost
       FROM production_orders po
       JOIN products p
         ON p.id = po.product_id
        AND p.company_id = po.company_id
       LEFT JOIN boms b
         ON b.id = po.bom_id
        AND b.company_id = po.company_id
       LEFT JOIN work_centers wc
         ON wc.id = po.work_center_id
        AND wc.company_id = po.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = po.cost_center_id
        AND cc.company_id = po.company_id
       LEFT JOIN warehouses sw
         ON sw.id = po.source_warehouse_id
        AND sw.company_id = po.company_id
       LEFT JOIN warehouses ww
         ON ww.id = po.wip_warehouse_id
        AND ww.company_id = po.company_id
       LEFT JOIN warehouses tw
         ON tw.id = po.target_warehouse_id
        AND tw.company_id = po.company_id
       LEFT JOIN units u
         ON u.id = po.unit_id
       LEFT JOIN sales_orders so
         ON so.id = po.sales_order_id
        AND so.company_id = po.company_id
       LEFT JOIN users u_created
         ON u_created.id = po.created_by
       LEFT JOIN users u_approved
         ON u_approved.id = po.approved_by
       LEFT JOIN LATERAL (
         SELECT
           COUNT(*)::int AS materials_count,
           COALESCE(SUM(pom.total_cost), 0) AS estimated_material_cost
         FROM production_order_materials pom
         WHERE pom.production_order_id = po.id
           AND pom.company_id = po.company_id
       ) mat_agg ON true
       WHERE ${conditions.join(' AND ')}
       ORDER BY po.order_date DESC, po.created_at DESC`,
      params
    );

    return rows;
  }

  /**
   * جلب أمر إنتاج محدد بالمعرّف مع المواد المطلوبة وملخص الصرف والتكاليف والتوريد
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         po.*,
         p.sku AS product_sku,
         p.name AS product_name,
         p.track_batches AS product_track_batches,
         p.track_expiry AS product_track_expiry,
         b.bom_number,
         b.version AS bom_version,
         wc.name AS work_center_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         sw.name AS source_warehouse_name,
         ww.name AS wip_warehouse_name,
         tw.name AS target_warehouse_name,
         u.name AS unit_name,
         so.order_number AS sales_order_number,
         u_created.name AS created_by_name,
         u_approved.name AS approved_by_name,
         u_closed.name AS closed_by_name,
         u_cancelled.name AS cancelled_by_name
       FROM production_orders po
       JOIN products p
         ON p.id = po.product_id
        AND p.company_id = po.company_id
       LEFT JOIN boms b
         ON b.id = po.bom_id
        AND b.company_id = po.company_id
       LEFT JOIN work_centers wc
         ON wc.id = po.work_center_id
        AND wc.company_id = po.company_id
       LEFT JOIN cost_centers cc
         ON cc.id = po.cost_center_id
        AND cc.company_id = po.company_id
       LEFT JOIN warehouses sw
         ON sw.id = po.source_warehouse_id
        AND sw.company_id = po.company_id
       LEFT JOIN warehouses ww
         ON ww.id = po.wip_warehouse_id
        AND ww.company_id = po.company_id
       LEFT JOIN warehouses tw
         ON tw.id = po.target_warehouse_id
        AND tw.company_id = po.company_id
       LEFT JOIN units u
         ON u.id = po.unit_id
       LEFT JOIN sales_orders so
         ON so.id = po.sales_order_id
        AND so.company_id = po.company_id
       LEFT JOIN users u_created
         ON u_created.id = po.created_by
       LEFT JOIN users u_approved
         ON u_approved.id = po.approved_by
       LEFT JOIN users u_closed
         ON u_closed.id = po.closed_by
       LEFT JOIN users u_cancelled
         ON u_cancelled.id = po.cancelled_by
       WHERE po.id = $1 AND po.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const order = rows[0] || null;
    if (!order) return null;

    order.materials = await this.listMaterials(companyId, id, client);
    return order;
  }

  /**
   * جلب أمر إنتاج برقم الأمر داخل الشركة
   */
  static async findByNumber(companyId, orderNumber, client = pool) {
    const { rows } = await client.query(
      `SELECT po.*
       FROM production_orders po
       WHERE po.company_id = $1
         AND po.order_number = $2
       LIMIT 1`,
      [companyId, orderNumber]
    );

    return rows[0] || null;
  }

  /**
   * جلب بنود المواد الخام المطلوبة لأمر إنتاج محدد
   */
  static async listMaterials(companyId, productionOrderId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         pom.*,
         p.sku AS product_sku,
         p.name AS product_name,
         p.track_batches,
         p.track_expiry,
         w.name AS warehouse_name,
         u.name AS unit_name
       FROM production_order_materials pom
       JOIN products p
         ON p.id = pom.product_id
        AND p.company_id = pom.company_id
       LEFT JOIN warehouses w
         ON w.id = pom.warehouse_id
        AND w.company_id = pom.company_id
       LEFT JOIN units u
         ON u.id = pom.unit_id
       WHERE pom.company_id = $1
         AND pom.production_order_id = $2
       ORDER BY pom.sort_order ASC, pom.id ASC`,
      [companyId, productionOrderId]
    );

    return rows;
  }

  /**
   * إنشاء أمر إنتاج جديد بحالة مسودة (draft) مع إمكانية توليد المواد تلقائياً من BOM أو تمريرها يدوياً
   */
  static async create(companyId, payload, client = pool) {
    const {
      order_number,
      order_date = null,
      product_id,
      bom_id = null,
      work_center_id = null,
      cost_center_id = null,
      source_warehouse_id,
      wip_warehouse_id = null,
      target_warehouse_id,
      unit_id = null,
      conversion_factor = 1,
      planned_quantity,
      planned_start_date = null,
      planned_end_date = null,
      priority = 'normal',
      wip_account_id = null,
      sales_order_id = null,
      notes = null,
      created_by = null,
      populate_from_bom = true,
      materials = null,
    } = payload;

    const { rows } = await client.query(
      `INSERT INTO production_orders (
         company_id,
         order_number,
         order_date,
         product_id,
         bom_id,
         work_center_id,
         cost_center_id,
         source_warehouse_id,
         wip_warehouse_id,
         target_warehouse_id,
         unit_id,
         conversion_factor,
         planned_quantity,
         planned_start_date,
         planned_end_date,
         priority,
         status,
         wip_account_id,
         sales_order_id,
         notes,
         created_by
       )
       VALUES (
         $1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14::date, $15::date, $16, 'draft', $17, $18, $19, $20
       )
       RETURNING *`,
      [
        companyId,
        order_number,
        order_date,
        product_id,
        bom_id,
        work_center_id,
        cost_center_id,
        source_warehouse_id,
        wip_warehouse_id,
        target_warehouse_id,
        unit_id,
        conversion_factor,
        planned_quantity,
        planned_start_date,
        planned_end_date,
        priority,
        wip_account_id,
        sales_order_id,
        notes,
        created_by,
      ]
    );

    const created = rows[0];

    if (Array.isArray(materials)) {
      await this.replaceMaterials(companyId, created.id, materials, source_warehouse_id, client);
    } else if (populate_from_bom && created.bom_id) {
      await this.populateMaterialsFromBom(companyId, created.id, client);
    }

    return this.findById(companyId, created.id, client);
  }

  /**
   * تحديث بيانات أمر إنتاج في الحالات القابلة للتعديل (draft, returned_for_edit, approved)
   */
  static async updateEditable(companyId, id, payload = {}, client = pool) {
    const allowedStatuses = ['draft', 'returned_for_edit', 'approved'];
    const fields = [];
    const params = [];

    const mapField = (key, column, cast = '') => {
      if (payload[key] !== undefined) {
        params.push(payload[key]);
        fields.push(`${column} = $${params.length}${cast}`);
      }
    };

    mapField('order_date', 'order_date', '::date');
    mapField('product_id', 'product_id');
    mapField('bom_id', 'bom_id');
    mapField('work_center_id', 'work_center_id');
    mapField('cost_center_id', 'cost_center_id');
    mapField('source_warehouse_id', 'source_warehouse_id');
    mapField('wip_warehouse_id', 'wip_warehouse_id');
    mapField('target_warehouse_id', 'target_warehouse_id');
    mapField('unit_id', 'unit_id');
    mapField('conversion_factor', 'conversion_factor');
    mapField('planned_quantity', 'planned_quantity');
    mapField('planned_start_date', 'planned_start_date', '::date');
    mapField('planned_end_date', 'planned_end_date', '::date');
    mapField('priority', 'priority');
    mapField('wip_account_id', 'wip_account_id');
    mapField('sales_order_id', 'sales_order_id');
    mapField('notes', 'notes');

    let updatedOrder = null;

    if (fields.length > 0) {
      params.push(id, companyId, allowedStatuses);
      const { rows } = await client.query(
        `UPDATE production_orders
            SET ${fields.join(', ')}, updated_at = NOW()
          WHERE id = $${params.length - 2}
            AND company_id = $${params.length - 1}
            AND status = ANY($${params.length}::text[])
          RETURNING *`,
        params
      );

      updatedOrder = rows[0] || null;
      if (!updatedOrder) return null;
    } else {
      const existing = await this.findById(companyId, id, client);
      if (!existing || !allowedStatuses.includes(existing.status)) return null;
      updatedOrder = existing;
    }

    if (Array.isArray(payload.materials)) {
      await this.replaceMaterials(
        companyId,
        id,
        payload.materials,
        updatedOrder.source_warehouse_id,
        client
      );
    } else if (payload.repopulate_from_bom && updatedOrder.bom_id) {
      await this.populateMaterialsFromBom(companyId, id, client);
    }

    return this.findById(companyId, id, client);
  }

  /**
   * توليد / إعادة توليد مواد أمر الإنتاج من BOM عبر الإجراء المخزّن fn_populate_po_materials_from_bom
   */
  static async populateMaterialsFromBom(companyId, productionOrderId, client = pool) {
    const { rows: checkRows } = await client.query(
      `SELECT id FROM production_orders WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [productionOrderId, companyId]
    );
    if (!checkRows[0]) return null;

    const { rows } = await client.query(
      `SELECT public.fn_populate_po_materials_from_bom($1) AS populated_count`,
      [productionOrderId]
    );

    const materials = await this.listMaterials(companyId, productionOrderId, client);
    return {
      populated_count: Number(rows[0]?.populated_count || 0),
      materials,
    };
  }

  /**
   * استبدال بنود المواد المطلوبة لأمر الإنتاج يدوياً
   */
  static async replaceMaterials(
    companyId,
    productionOrderId,
    materials = [],
    defaultWarehouseId = null,
    client = pool
  ) {
    await client.query(
      `DELETE FROM production_order_materials
       WHERE company_id = $1
         AND production_order_id = $2`,
      [companyId, productionOrderId]
    );

    if (!materials.length) return [];

    const inserted = [];
    for (let i = 0; i < materials.length; i += 1) {
      const mat = materials[i];
      const conversionFactor = Number(mat.conversion_factor ?? 1);
      const requiredQuantity = Number(mat.required_quantity);
      const unitCost = Number(mat.unit_cost ?? 0);
      const totalCost =
        mat.total_cost !== undefined && mat.total_cost !== null
          ? Number(mat.total_cost)
          : Number((requiredQuantity * conversionFactor * unitCost).toFixed(2));

      const { rows } = await client.query(
        `INSERT INTO production_order_materials (
           company_id,
           production_order_id,
           product_id,
           warehouse_id,
           unit_id,
           conversion_factor,
           required_quantity,
           reserved_quantity,
           issued_quantity,
           returned_quantity,
           unit_cost,
           total_cost,
           sort_order
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING *`,
        [
          companyId,
          productionOrderId,
          mat.product_id,
          mat.warehouse_id || defaultWarehouseId,
          mat.unit_id || null,
          conversionFactor,
          requiredQuantity,
          Number(mat.reserved_quantity ?? 0),
          Number(mat.issued_quantity ?? 0),
          Number(mat.returned_quantity ?? 0),
          unitCost,
          totalCost,
          mat.sort_order ?? i + 1,
        ]
      );
      inserted.push(rows[0]);
    }

    return inserted;
  }

  /**
   * تغيير حالة أمر الإنتاج مع التحقق من الانتقالات المسموحة وتعبئة حقول الاعتماد/الإغلاق/الإلغاء
   */
  static async transitionStatus(
    companyId,
    id,
    nextStatus,
    { actorId = null, cancelReason = null, notes = null, approvalRequestId = null } = {},
    client = pool
  ) {
    const allowedTransitions = {
      draft: ['pending_approval', 'approved', 'released', 'cancelled'],
      pending_approval: ['approved', 'returned_for_edit', 'rejected', 'cancelled'],
      returned_for_edit: ['pending_approval', 'approved', 'cancelled'],
      approved: ['released', 'in_progress', 'cancelled'],
      released: ['in_progress', 'completed', 'cancelled'],
      in_progress: ['completed', 'closed', 'cancelled'],
      completed: ['closed', 'in_progress'],
    };

    const existing = await this.findById(companyId, id, client);
    if (!existing) return null;

    const validNext = allowedTransitions[existing.status] || [];
    if (!validNext.includes(nextStatus)) {
      const err = new Error(
        `Invalid production order status transition from "${existing.status}" to "${nextStatus}"`
      );
      err.code = 'INVALID_STATUS_TRANSITION';
      throw err;
    }

    const extraSets = [];
    const params = [nextStatus];

    if (nextStatus === 'approved') {
      params.push(actorId);
      extraSets.push(`approved_by = COALESCE($${params.length}, approved_by)`, 'approved_at = COALESCE(approved_at, NOW())');
    }

    if (nextStatus === 'in_progress') {
      extraSets.push('actual_start_at = COALESCE(actual_start_at, NOW())');
    }

    if (nextStatus === 'completed') {
      extraSets.push('actual_end_at = COALESCE(actual_end_at, NOW())');
    }

    if (nextStatus === 'closed') {
      params.push(actorId);
      extraSets.push(`closed_by = $${params.length}`, 'closed_at = NOW()', 'actual_end_at = COALESCE(actual_end_at, NOW())');
    }

    if (nextStatus === 'cancelled') {
      params.push(actorId, cancelReason);
      extraSets.push(
        `cancelled_by = $${params.length - 1}`,
        'cancelled_at = NOW()',
        `cancel_reason = COALESCE($${params.length}, cancel_reason)`
      );
    }

    if (approvalRequestId !== undefined && approvalRequestId !== null) {
      params.push(approvalRequestId);
      extraSets.push(`approval_request_id = $${params.length}`);
    }

    if (notes !== undefined && notes !== null) {
      params.push(notes);
      extraSets.push(`notes = $${params.length}`);
    }

    params.push(id, companyId, existing.status);
    const { rows } = await client.query(
      `UPDATE production_orders
          SET status = $1${extraSets.length ? `, ${extraSets.join(', ')}` : ''},
              updated_at = NOW()
        WHERE id = $${params.length - 2}
          AND company_id = $${params.length - 1}
          AND status = $${params.length}
        RETURNING *`,
      params
    );

    if (!rows[0]) return null;
    return this.findById(companyId, id, client);
  }

  /**
   * حذف أمر إنتاج في حالة المسودة (draft) فقط
   */
  static async removeDraft(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM production_orders
        WHERE id = $1
          AND company_id = $2
          AND status = 'draft'
        RETURNING id`,
      [id, companyId]
    );

    return Boolean(rows[0]);
  }
}

module.exports = ProductionOrder;
module.exports.VALID_PRIORITIES = VALID_PRIORITIES;
module.exports.VALID_STATUSES = VALID_STATUSES;
