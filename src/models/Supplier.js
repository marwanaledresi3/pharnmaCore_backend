const {pool} = require('../config/pool');

class Supplier {
  static async list(companyId, { search, is_active, page = 1, limit = 20 }) {
    const params = [companyId];
    const conds = ['s.company_id = $1'];

    if (search) {
      params.push(`%${search}%`);
      conds.push(`(s.name ILIKE $${params.length} OR s.phone ILIKE $${params.length} OR s.email ILIKE $${params.length})`);
    }
    if (is_active !== undefined) {
      params.push(is_active);
      conds.push(`s.is_active = $${params.length}`);
    }

    const offset = (Number(page) - 1) * Number(limit);
    params.push(limit, offset);

    const rows = await pool.query(
      `SELECT s.id, s.source_company_id, s.connected_company_id  , s.name, s.phone, s.email, s.address, s.tax_number,
              s.account_id, s.is_active, s.created_at
       FROM suppliers s
       WHERE ${conds.join(' AND ')}
       ORDER BY s.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM suppliers s WHERE ${conds.join(' AND ')}`,
      params.slice(0, -2)
    );

    return {
      items: rows.rows,
      pagination: {
        page: Number(page), limit: Number(limit),
        total: countRes.rows[0].total,
        pages: Math.ceil(countRes.rows[0].total / Number(limit)),
      },
    };
  }

  static async findById(companyId, id) {
    const r = await pool.query(
      `SELECT id,source_company_id, connected_company_id, user_id, name, phone, email, address, tax_number,
              account_id, is_active, created_at
       FROM suppliers WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  
static async create(client, companyId, data) {
  const networkCompanyId =
    data.connected_company_id || data.source_company_id || null;
  const sourceCompanyId = networkCompanyId;
  const connectedCompanyId = networkCompanyId;

  if (networkCompanyId) {
    const existing = await client.query(
      `SELECT id, name, code, phone, email, address, tax_number,
              source_company_id, connected_company_id,
              is_active, created_at
       FROM suppliers
       WHERE company_id = $1
         AND (source_company_id = $2 OR connected_company_id = $2)
       LIMIT 1`,
      [companyId, networkCompanyId]
    );

    if (existing.rows[0]) {
      if (
        existing.rows[0].source_company_id !== networkCompanyId ||
        existing.rows[0].connected_company_id !== networkCompanyId
      ) {
        const repaired = await client.query(
          `UPDATE suppliers
           SET source_company_id = $2,
               connected_company_id = $2
           WHERE id = $1
           RETURNING id, name, code, phone, email, address, tax_number,
                     source_company_id, connected_company_id,
                     is_active, created_at`,
          [existing.rows[0].id, networkCompanyId]
        );
        return repaired.rows[0];
      }
      return existing.rows[0];
    }
  }
  const r = await client.query(
    `INSERT INTO suppliers (
      company_id,
      user_id,
      name,
      phone,
      email,
      address,
      tax_number,
      account_id,
      code,
      source_company_id,
      connected_company_id
    )
    VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8,
      (
        SELECT 'SUP-' ||
          LPAD((COUNT(*) + 1)::text, 4, '0')
        FROM suppliers
        WHERE company_id = $1
      ),
      $9, $10
    )
    ON CONFLICT (company_id, source_company_id)
      WHERE source_company_id IS NOT NULL
    DO NOTHING
    RETURNING id, name, code, phone, email, address, tax_number,
              source_company_id, connected_company_id, is_active, created_at`,
    [
      companyId,
      data.user_id || null,
      data.name,
      data.phone || null,
      data.email || null,
      data.address || null,
      data.tax_number || null,
      data.account_id || null,
      sourceCompanyId,
      connectedCompanyId,
    ]
  );

  if (r.rows[0]) return r.rows[0];

  if (sourceCompanyId) {
    const existing = await client.query(
      `SELECT id, name, code, phone, email, address, tax_number,
              source_company_id, connected_company_id,
              is_active, created_at
       FROM suppliers
       WHERE company_id = $1
         AND (source_company_id = $2 OR connected_company_id = $2)
       LIMIT 1`,
      [companyId, sourceCompanyId]
    );

    if (existing.rows[0]) return existing.rows[0];
  }

  throw new Error('تعذر إنشاء سجل المورد');
}

  static async update(companyId, id, payload) {
    const allowed = ['name', 'phone', 'email', 'address', 'tax_number',
                     'account_id', 'is_active', 'user_id',
                     'source_company_id', 'connected_company_id'];
    const fields = [];
    const params = [];
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        params.push(payload[k]);
        fields.push(`${k} = $${params.length}`);
      }
    }
    if (!fields.length) return null;
    params.push(id, companyId);
    const r = await pool.query(
      `UPDATE suppliers SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING id, name, phone, email, is_active`,
      params
    );
    return r.rows[0] || null;
  }

  static async delete(companyId, id) {
    const r = await pool.query(
      `DELETE FROM suppliers WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    return r.rowCount > 0;
  }

  static async getBalance(companyId, supplierId) {
    const r = await pool.query(
      `SELECT COALESCE(SUM(i.total - i.paid_amount), 0)::numeric AS outstanding
       FROM invoices i
       WHERE i.company_id = $1 AND i.supplier_id = $2
         AND i.status IN ('unpaid', 'partial')`,
      [companyId, supplierId]
    );
    return { outstanding: Number(r.rows[0].outstanding) };
  }
}

module.exports = Supplier;