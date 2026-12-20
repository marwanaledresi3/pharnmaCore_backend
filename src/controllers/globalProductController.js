// controllers/globalProductController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const GlobalProduct = require('../models/GlobalProduct');

// ═══════════════════════════════════════════════════════════════════════════
// Search / Get
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /api/global-products/search
 */
const search = asyncHandler(async (req, res) => {
  try {
    const result = await GlobalProduct.search({
      search: req.query.search,
      product_type: req.query.product_type,
      status: req.query.status,
      is_verified:
        req.query.is_verified === undefined
          ? undefined
          : req.query.is_verified === 'true',
      is_otc:
        req.query.is_otc === undefined
          ? undefined
          : req.query.is_otc === 'true',
      requires_prescription:
        req.query.requires_prescription === undefined
          ? undefined
          : req.query.requires_prescription === 'true',
      atc_code: req.query.atc_code,
      manufacturer: req.query.manufacturer,
      category: req.query.category,
      page: req.query.page,
      limit: req.query.limit,
    });

    return res.json({
      success: true,
      ...result,
    });
  } catch (error) {
    console.error('[GlobalProductController.search] Error:', {
      message: error.message,
      code: error.code,
      stack: error.stack,
      query: req.query,
    });

    return res.status(500).json({
      success: false,
      message: 'حدث خطأ أثناء البحث عن المنتجات العامة',
      ...(process.env.NODE_ENV !== 'production' && {
        error: error.message,
        code: error.code,
      }),
    });
  }
});
/**
 * GET /api/global-products/:id
 */
const getOne = asyncHandler(async (req, res) => {
  const product = await GlobalProduct.findById(req.params.id);
  if (!product) throw new ApiError(404, 'Global product not found');
  res.json({ success: true, data: product });
});

/**
 * GET /api/global-products/by-barcode/:barcode
 */
const getByBarcode = asyncHandler(async (req, res) => {
  const product = await GlobalProduct.findByBarcode(req.params.barcode);
  if (!product) throw new ApiError(404, 'No global product with this barcode');
  res.json({ success: true, data: product });
});

// ═══════════════════════════════════════════════════════════════════════════
// Create
// ═══════════════════════════════════════════════════════════════════════════

/**
 * POST /api/global-products
 */
function isCatalogAdmin(user) {
  if (!user) return false;
  if (user.is_super_admin === true) return true;
  if (Array.isArray(user.roles)) {
    const isOwnerOrAdmin = user.roles.some((role) => {
      const name = typeof role === 'string' ? role : role?.name;
      return typeof name === 'string' &&
        ['owner', 'admin'].includes(name.toLowerCase());
    });
    if (isOwnerOrAdmin) return true;
  }
  if (typeof user.role === 'string' && ['admin', 'owner', 'manager'].includes(user.role.toLowerCase())) {
    return true;
  }
  if (Array.isArray(user.permissions)) {
    return user.permissions.some((p) =>
      ['global_products.manage', 'global_products.verify', 'admin'].includes(p)
    );
  }
  return false;
}

const create = asyncHandler(async (req, res) => {
  const companyId = req.user?.company_id || null;
  const body = req.body || {};

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const unit = typeof body.unit === 'string' ? body.unit.trim() : '';
  const productType = typeof body.product_type === 'string' ? body.product_type.trim() : '';
  const dosageForm = typeof body.dosage_form === 'string' ? body.dosage_form.trim() : '';
  const activeIngredient =
    typeof body.active_ingredient === 'string' ? body.active_ingredient.trim() : '';
  const controlledSchedule =
    typeof body.controlled_schedule === 'string' ? body.controlled_schedule.trim() : '';

  if (!name) throw new ApiError(400, 'name is required');
  if (!unit) throw new ApiError(400, 'unit is required');
  if (!productType) {
    throw new ApiError(400, 'product_type is required (drug/supplement/...)');
  }
  if (productType === 'drug' && !dosageForm) {
    throw new ApiError(400, 'dosage_form is required when product_type = drug');
  }
  if (productType === 'drug' && !activeIngredient) {
    throw new ApiError(400, 'active_ingredient is required when product_type = drug');
  }
  if (body.is_otc === true && body.requires_prescription === true) {
    throw new ApiError(400, 'is_otc and requires_prescription cannot both be true');
  }
  if (body.is_controlled === true && !controlledSchedule) {
    throw new ApiError(400, 'controlled_schedule is required when is_controlled = true');
  }

  let status = body.status;
  if (!status) {
    status = req.user?.is_super_admin ? 'active' : 'pending_review';
  }
  if (!['active', 'pending_review'].includes(status)) {
    throw new ApiError(400, 'status must be "active" or "pending_review"');
  }

  const created = await GlobalProduct.create(companyId, {
    ...body,
    name,
    unit,
    product_type: productType,
    dosage_form: dosageForm || null,
    active_ingredient: activeIngredient || null,
    controlled_schedule: controlledSchedule || null,
    status,
    is_verified: status === 'active' ? true : false,
  });

  if (!created) {
    throw new ApiError(409, 'A global product with this barcode already exists');
  }

  res.status(201).json({ success: true, data: created });
});




// ═══════════════════════════════════════════════════════════════════════════
// Update
// ═══════════════════════════════════════════════════════════════════════════

/**
 * PATCH /api/global-products/:id
 */
const update = asyncHandler(async (req, res) => {
  const product = await GlobalProduct.findById(req.params.id);
  if (!product) throw new ApiError(404, 'Global product not found');

  // لا يسمح بتعديل منتج مؤرشف/مدموج
  if (product.status === 'archived' || product.status === 'merged') {
    throw new ApiError(400, `Cannot update a product with status '${product.status}'`);
  }

  const updated = await GlobalProduct.update(req.params.id, req.body);
  if (!updated) throw new ApiError(400, 'No fields to update');
  res.json({ success: true, data: updated });
});

// ═══════════════════════════════════════════════════════════════════════════
// Verify / Archive / Merge
// ═══════════════════════════════════════════════════════════════════════════

/**
 * POST /api/global-products/:id/verify
 * يحوّل pending_review → active
 */
const verify = asyncHandler(async (req, res) => {
  if (!isCatalogAdmin(req.user)) {
    throw new ApiError(403, 'Forbidden: admin privileges required to verify global products');
  }
  const verified = await GlobalProduct.verify(req.params.id, req.user.id);
  if (!verified) {
    throw new ApiError(
      400,
      'Cannot verify: product not found, already verified, or not in pending_review'
    );
  }
  res.json({ success: true, data: verified });
});

/**
 * POST /api/global-products/:id/archive
 */
const archive = asyncHandler(async (req, res) => {
  if (!isCatalogAdmin(req.user)) {
    throw new ApiError(403, 'Forbidden: admin privileges required to archive global products');
  }
  const reason = req.body && typeof req.body.reason === 'string' ? req.body.reason : null;
  const archived = await GlobalProduct.archive(req.params.id, reason);
  if (!archived) {
    throw new ApiError(400, 'Cannot archive: product not found or already archived');
  }
  res.json({ success: true, data: archived });
});

/**
 * POST /api/global-products/:id/merge
 * Body: { target_id }
 */
const merge = asyncHandler(async (req, res) => {
  if (!isCatalogAdmin(req.user)) {
    throw new ApiError(403, 'Forbidden: admin privileges required to merge global products');
  }
  const targetId = req.body?.target_id;
  if (!targetId) throw new ApiError(400, 'target_id is required');
  if (targetId === req.params.id) {
    throw new ApiError(400, 'Cannot merge a product with itself');
  }

  const result = await GlobalProduct.merge(
    req.params.id,
    targetId,
    req.user.id
  );

  res.json({
    success: true,
    message: 'Products merged successfully',
    data: result,
  });
});
// ═══════════════════════════════════════════════════════════════════════════
// Company contributions
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /api/global-products/my-contributions
 */
const myContributions = asyncHandler(async (req, res) => {
  const result = await GlobalProduct.listByCompany(req.user.company_id, {
    page: req.query.page,
    limit: req.query.limit,
  });
  res.json({ success: true, ...result });
});

// ═══════════════════════════════════════════════════════════════════════════
// Stats
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /api/global-products/stats
 */
const stats = asyncHandler(async (req, res) => {
  if (!isCatalogAdmin(req.user)) {
    throw new ApiError(403, 'Forbidden: admin privileges required to view catalog stats');
  }
  const byStatus = await GlobalProduct.countByStatus();
  const total = byStatus.reduce((sum, r) => sum + r.count, 0);
  res.json({
    success: true,
    data: { total, by_status: byStatus },
  });
});


// ═══════════════════════════════════════════════════════════════════════════
// Export
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  // Read
  search,
  getOne,
  getByBarcode,

  // Write
  create,
  update,

  // Admin
  verify,
  archive,
  merge,

  // Company
  myContributions,

  // Stats
  stats,
};