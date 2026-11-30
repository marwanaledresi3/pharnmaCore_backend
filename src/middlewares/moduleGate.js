// middlewares/moduleGate.js
const ApiError = require('../errors/ApiError');
const Module = require('../models/Module');

// Cache خفيف لكل شركة لمدة 30 ثانية لتفادي استعلام متكرر مع كل Request
const MODULE_CACHE_TTL_MS = 30 * 1000;
const companyModulesCache = new Map(); // companyId -> { codes: Set<string>, expiresAt: number }

function invalidateModuleCache(companyId) {
  if (companyId) {
    companyModulesCache.delete(String(companyId));
  } else {
    companyModulesCache.clear();
  }
}

async function loadEnabledModuleSet(companyId) {
  const key = String(companyId);
  const now = Date.now();
  const cached = companyModulesCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.codes;
  }

  const codes = await Module.getEnabledCodes(companyId);
  const set = new Set(codes);
  companyModulesCache.set(key, { codes: set, expiresAt: now + MODULE_CACHE_TTL_MS });
  return set;
}

/**
 * Middleware يضمن أن الوحدة المطلوبة مفعلة للشركة الحالية.
 * يمكن تمرير أكثر من كود (بشرط تحقق واحد منها على الأقل، أو كلها حسب الخيار).
 */
const requireModule = (moduleCode, customMessage = null) => async (req, res, next) => {
  try {
    const companyId = req.user?.company_id;
    if (!companyId) {
      return next(new ApiError(400, 'This operation requires a company context'));
    }

    const enabledSet = await loadEnabledModuleSet(companyId);
    req.enabledModules = Array.from(enabledSet);

    if (!enabledSet.has(moduleCode)) {
      return next(
        new ApiError(
          403,
          customMessage || `الوحدة "${moduleCode}" غير مفعّلة لهذه الشركة`
        )
      );
    }

    return next();
  } catch (err) {
    return next(err);
  }
};

/**
 * يسمح بالوصول إذا كانت أي واحدة من الوحدات المحددة مفعلة
 */
const requireAnyModule = (...moduleCodes) => async (req, res, next) => {
  try {
    const companyId = req.user?.company_id;
    if (!companyId) {
      return next(new ApiError(400, 'This operation requires a company context'));
    }

    const enabledSet = await loadEnabledModuleSet(companyId);
    req.enabledModules = Array.from(enabledSet);

    const ok = moduleCodes.some((c) => enabledSet.has(c));
    if (!ok) {
      return next(
        new ApiError(
          403,
          `يتطلب الوصول تفعيل إحدى الوحدات: ${moduleCodes.join(', ')}`
        )
      );
    }

    return next();
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  requireModule,
  requireAnyModule,
  invalidateModuleCache,
  loadEnabledModuleSet,
};