// models/SalesOrder.js
const { pool } = require('../config/pool');

function paginate(page, limit, def = 20, max = 100) {
  const safeLimit = Math.min(Math.max(Number(limit) || def, 1), max);
  const safePage = Math.max(Number(page) || 1, 1);
  return {
    page: safePage,
    limit: safeLimit,
    offset: (safePage - 1) * safeLimit,
  };
}

class SalesOrder {
  /**
   * قائمة أوامر البيع مع الفلاتر والترقيم.
   */
  static async list(companyId, {
    status,
    customer_id,
    project_id,
    warehouse_id,
    cash_register_id,
     quotation_id, 
    date_from,
    date_to,
    search,
    has_journal_entry,
    page = 1,
    limit = 20,
  } = {}) {
    const { page: pg, limit: lm, offset } = paginate(page, limit);
    const params = [companyId];
    const conds = ['so.company_id = $1'];

    if (status) {
      params.push(status);
      conds.push(`so.status = $${params.length}`);
    }
    if (customer_id) {
      params.push(customer_id);
      conds.push(`so.customer_id = $${params.length}`);
    }
    if (project_id) {
      params.push(project_id);
      conds.push(`so.project_id = $${params.length}`);
    }
    if (warehouse_id) {
      params.push(warehouse_id);
      conds.push(`so.warehouse_id = $${params.length}`);
    }
    if (cash_register_id) {
      params.push(cash_register_id);
      conds.push(`so.cash_register_id = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`so.order_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`so.order_date <= $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const p = params.length;
      conds.push(`(
        so.order_number ILIKE $${p}
        OR c.name ILIKE $${p}
        OR c.code ILIKE $${p}
        OR pr.name ILIKE $${p}
        OR pr.project_number ILIKE $${p}
      )`);
    }
    if (quotation_id) {
      params.push(quotation_id);
      conds.push(`so.quotation_id = $${params.length}`);
    }
    if (has_journal_entry === true) {
      conds.push(`so.journal_entry_id IS NOT NULL`);
    } else if (has_journal_entry === false) {
      conds.push(`so.journal_entry_id IS NULL`);
    }

    params.push(lm, offset);

    const rows = await pool.query(
      `SELECT
         so.id,
         so.order_number,
         so.order_date,
         so.status,

         so.payment_type,
         so.payment_method,
         so.paid_amount,

         so.currency_id,
         cu.code   AS currency_code,
         cu.symbol AS currency_symbol,
         so.exchange_rate,

         so.subtotal,
         so.tax_total,
         so.total,

         so.customer_id,
         c.name AS customer_name,
         c.code AS customer_code,

         so.project_id,
         pr.name AS project_name,
         pr.project_number AS project_number,

         so.warehouse_id,
         w.name AS warehouse_name,

         so.cash_register_id,
         cr.name AS cash_register_name,
         cr.code AS cash_register_code,

         so.journal_entry_id,
         so.quotation_id,
         sq.quotation_number AS sales_quotation_number,
         sq.revision_no      AS sales_quotation_revision,

         so.created_by,
         u.name AS created_by_name,

         (SELECT COUNT(*)::int
          FROM sales_order_items soi
          WHERE soi.order_id = so.id) AS items_count,

         so.created_at,
         so.updated_at

       FROM sales_orders so
       JOIN customers c ON c.id = so.customer_id
       JOIN currencies cu ON cu.id = so.currency_id
       LEFT JOIN projects pr ON pr.id = so.project_id
       LEFT JOIN warehouses w ON w.id = so.warehouse_id
       LEFT JOIN cash_registers cr ON cr.id = so.cash_register_id
       LEFT JOIN users u ON u.id = so.created_by
       LEFT JOIN sales_quotations sq ON sq.id = so.quotation_id AND sq.company_id = so.company_id 
       WHERE ${conds.join(' AND ')}
       ORDER BY so.order_date DESC, so.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total
       FROM sales_orders so
       JOIN customers c ON c.id = so.customer_id
       LEFT JOIN projects pr ON pr.id = so.project_id
       WHERE ${conds.join(' AND ')}`,
      params.slice(0, -2)
    );

    const total = countRes.rows[0].total;
    return {
      items: rows.rows,
      pagination: {
        page: pg,
        limit: lm,
        total,
        pages: Math.ceil(total / lm),
      },
    };
  }

  /**
   * تفاصيل أمر بيع واحد + البنود.
   */
  static async findById(companyId, id) {
    const head = await pool.query(
      `SELECT
         so.*,
         c.name      AS customer_name,
         c.code      AS customer_code,
         pr.name     AS project_name,
         pr.project_number AS project_number,
         cu.code     AS currency_code,
         cu.symbol   AS currency_symbol,
         u.name      AS created_by_name,
         w.name      AS warehouse_name,
         w.code      AS warehouse_code,
         cr.name     AS cash_register_name,
         cr.code     AS cash_register_code,
         sq.quotation_number AS sales_quotation_number,  
         sq.revision_no      AS sales_quotation_revision
       FROM sales_orders so
       JOIN customers c ON c.id = so.customer_id
       JOIN currencies cu ON cu.id = so.currency_id
       LEFT JOIN projects pr ON pr.id = so.project_id
       LEFT JOIN warehouses w ON w.id = so.warehouse_id
       LEFT JOIN cash_registers cr ON cr.id = so.cash_register_id
       LEFT JOIN users u ON u.id = so.created_by
       LEFT JOIN sales_quotations sq ON sq.id = so.quotation_id AND sq.company_id = so.company_id 
       WHERE so.id = $1 AND so.company_id = $2`,
      [id, companyId]
    );
    const order = head.rows[0];
    if (!order) return null;
    if (order.quotation_id) {
      const q = await pool.query(
        `SELECT id, quotation_number, revision_no, quotation_date, valid_until, status,
                subtotal, discount_rate, discount_amount, tax_total, total
          FROM sales_quotations
          WHERE id = $1 AND company_id = $2`,
        [order.quotation_id, companyId]
      );
      order.sales_quotation = q.rows[0] || null;
    }

    const items = await pool.query(
      `SELECT
         soi.*,
         p.name AS product_name,
         p.sku,
         u.code AS unit_code,
         u.name AS unit_name
       FROM sales_order_items soi
       JOIN products p ON p.id = soi.product_id
       LEFT JOIN units u ON u.id = soi.unit_id
       WHERE soi.order_id = $1
       ORDER BY soi.id`,
      [id]
    );
    order.items = items.rows;
    return order;
  }
}

module.exports = SalesOrder;