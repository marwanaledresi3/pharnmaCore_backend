// services/moduleService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const ModuleModel = require('../models/Module');

async function setLocalContext(client, companyId, userId) {
  await client.query(
    `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
    [String(companyId), userId ? String(userId) : '']
  );
}

async function listIndustries() {
  return ModuleModel.listIndustries();
}

async function getIndustryPresets(industryId) {
  const industry = await ModuleModel.findIndustryById(industryId);
  if (!industry) throw new ApiError(404, 'النشاط التجاري غير موجود');
  const presets = await ModuleModel.getIndustryPresets(industryId);
  return { industry, presets };
}

async function listCatalog() {
  return ModuleModel.listCatalog();
}

async function getCompanyModulesState(companyId, client = pool) {
  const [industries, modules] = await Promise.all([
    ModuleModel.getCompanyIndustries(companyId, client),
    ModuleModel.getCompanyModules(companyId, client),
  ]);

  const enabled_codes = modules.filter((m) => m.is_enabled).map((m) => m.code);

  return {
    industries,
    primary_industry: industries.find((i) => i.is_primary) || null,
    modules,
    enabled_codes,
  };
}

async function getMyEnabledModules(companyId) {
  const [enabled_codes, industries] = await Promise.all([
    ModuleModel.getEnabledModuleCodes(companyId),
    ModuleModel.getCompanyIndustries(companyId),
  ]);

  return {
    enabled_codes,
    primary_industry: industries.find((i) => i.is_primary) || null,
    industries,
  };
}

/**
 * تفعيل وحدة للشركة (مع تفعيل الاعتماديات المطلوبة تلقائياً أو التحقق منها)
 */
async function enableModule(
  companyId,
  userId,
  moduleCode,
  { config = {}, auto_enable_dependencies = true } = {}
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setLocalContext(client, companyId, userId);

    const mod = await ModuleModel.findModuleByCode(moduleCode, client);
    if (!mod || !mod.is_active) {
      throw new ApiError(404, `الوحدة (${moduleCode}) غير موجودة أو غير نشطة`);
    }

    const reqDeps = await ModuleModel.findRequiredDependenciesRecursive(mod.id, companyId, client);
    const disabledDeps = reqDeps.filter((d) => !d.is_enabled);

    if (disabledDeps.length > 0) {
      if (!auto_enable_dependencies) {
        throw new ApiError(
          400,
          `لا يمكن تفعيل (${mod.name}) قبل تفعيل الوحدات المطلوبة: ${disabledDeps.map((d) => d.name).join('، ')}`
        );
      }

      for (const dep of disabledDeps) {
        await ModuleModel.setCompanyModuleState(
          {
            companyId,
            moduleId: dep.id,
            isEnabled: true,
            activationSource: dep.is_core ? 'core' : 'manual',
            config: {},
            userId,
          },
          client
        );
      }
    }

    await ModuleModel.setCompanyModuleState(
      {
        companyId,
        moduleId: mod.id,
        isEnabled: true,
        activationSource: mod.is_core ? 'core' : 'manual',
        config,
        userId,
      },
      client
    );

    await client.query('COMMIT');
    return getCompanyModulesState(companyId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * تعطيل وحدة للشركة (محمية بالـ Trigger: fn_guard_company_module_state)
 */
async function disableModule(companyId, userId, moduleCode) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setLocalContext(client, companyId, userId);

    const mod = await ModuleModel.findModuleByCode(moduleCode, client);
    if (!mod) throw new ApiError(404, `الوحدة (${moduleCode}) غير موجودة`);
    if (mod.is_core) {
      throw new ApiError(400, `لا يمكن تعطيل الوحدة الأساسية (${mod.name})`);
    }

    const dependents = await ModuleModel.findEnabledDependents(mod.id, companyId, client);
    if (dependents.length > 0) {
      throw new ApiError(
        400,
        `لا يمكن تعطيل (${mod.name}) لأن الوحدات التالية تعتمد عليها: ${dependents.map((d) => d.name).join('، ')}`
      );
    }

    await ModuleModel.setCompanyModuleState(
      {
        companyId,
        moduleId: mod.id,
        isEnabled: false,
        activationSource: 'manual',
        config: {},
        userId,
      },
      client
    );

    await client.query('COMMIT');
    return getCompanyModulesState(companyId);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.message && err.message.includes('Cannot disable')) {
      throw new ApiError(400, err.message);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * تحديث إعدادات وحدة معينة للشركة
 */
async function updateModuleConfig(companyId, userId, moduleCode, config) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setLocalContext(client, companyId, userId);

    const mod = await ModuleModel.findModuleByCode(moduleCode, client);
    if (!mod) throw new ApiError(404, `الوحدة (${moduleCode}) غير موجودة`);

    const updated = await ModuleModel.updateCompanyModuleConfig(companyId, mod.id, config, client);
    if (!updated) {
      throw new ApiError(400, `الوحدة (${mod.name}) غير مهيأة لهذه الشركة بعد`);
    }

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * تحديد أنشطة الشركة وتطبيق القالب الافتراضي للنشاط (إضافي فقط بدون تعطيل القائم)
 */
async function setCompanyIndustries(
  companyId,
  userId,
  { primary_industry_id, industry_ids = [], apply_presets = true }
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setLocalContext(client, companyId, userId);

    const allIds = Array.from(new Set([primary_industry_id, ...industry_ids].filter(Boolean)));
    if (allIds.length === 0) {
      throw new ApiError(400, 'يجب اختيار نشاط تجاري واحد على الأقل');
    }

    const validIndustries = await ModuleModel.findActiveIndustriesByIds(allIds, client);
    if (validIndustries.length !== allIds.length) {
      throw new ApiError(400, 'أحد الأنشطة المختارة غير موجود أو غير نشط');
    }

    const primaryId = primary_industry_id || allIds[0];

    await ModuleModel.replaceCompanyIndustries(companyId, allIds, primaryId, userId, client);

    let appliedCount = 0;
    if (apply_presets) {
      for (const indId of allIds) {
        appliedCount += await ModuleModel.applyIndustryPresetsFn(companyId, indId, userId, client);
      }
    }

    await client.query('COMMIT');
    const state = await getCompanyModulesState(companyId);
    return { ...state, applied_modules_count: appliedCount };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function applyIndustryPresets(companyId, userId, industryId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setLocalContext(client, companyId, userId);

    const industry = await ModuleModel.findIndustryById(industryId, client);
    if (!industry || !industry.is_active) {
      throw new ApiError(404, 'النشاط التجاري غير موجود أو غير نشط');
    }

    const appliedCount = await ModuleModel.applyIndustryPresetsFn(companyId, industryId, userId, client);

    await client.query('COMMIT');
    const state = await getCompanyModulesState(companyId);
    return { ...state, applied_modules_count: appliedCount };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  listIndustries,
  getIndustryPresets,
  listCatalog,
  getCompanyModulesState,
  getMyEnabledModules,
  enableModule,
  disableModule,
  updateModuleConfig,
  setCompanyIndustries,
  applyIndustryPresets,
};