// services/return/confirm/lockReturn.js
const ApiError = require('../../../errors/ApiError');

async function lockReturn(client, companyId, returnId) {
  const r = await client.query(
    `SELECT * FROM returns
     WHERE id = $1 AND company_id = $2
     FOR UPDATE`,
    [returnId, companyId]
  );

  const ret = r.rows[0];
  if (!ret) throw new ApiError(404, 'Return not found');

  const confirmable = ['draft', 'approved'];
  if (!confirmable.includes(ret.status)) {
    if (['pending_approval', 'returned_for_edit'].includes(ret.status)) {
      throw new ApiError(400, 'المرتجع بانتظار الاعتماد في مركز الموافقات');
    }
    throw new ApiError(400, `لا يمكن تأكيد مرتجع في حالة "${ret.status}"`);
  }

  const itemsRes = await client.query(
    `SELECT ri.*, p.name AS product_name
     FROM return_items ri
     LEFT JOIN products p ON p.id = ri.product_id
     WHERE ri.return_id = $1`,
    [returnId]
  );

  if (!itemsRes.rowCount) {
    throw new ApiError(400, `المرتجع ${ret.return_number || returnId} لا يحتوي على بنود`);
  }
  if (itemsRes.rows.some((it) => !it.product_name)) {
    throw new ApiError(400, 'بعض المنتجات في المرتجع غير موجودة');
  }

  return { ret, items: itemsRes.rows };
}

module.exports = { lockReturn };