// models/Module.js
const { pool } = require('../config/pool');

class ModuleModel {
  static async listIndustries(client = pool) {
    const { rows } = await client.query(
      `SELECT id, code, name, name_en, description, icon, is_active, sort_order
       FROM industries
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, name ASC`
    );
    return rows;
  }

  static async findIndustryById(industryId, client = pool) {
    const { rows } = await client.query(
      `SELECT id, code, name, name_en, description, icon, is_active
       FROM industries
       WHERE id = $1`,
      [industryId]
    );
    return rows[0] || null;
  }

  static async findActiveIndustriesByIds(industryIds, client = pool) {
    const { rows } = await client.query(
      `SELECT id
       FROM industries
       WHERE id = ANY($1::uuid[]) AND is_active = TRUE`,
      [industryIds]
    );
    return rows;
  }

  static async listCatalog(client = pool) {
    const { rows } = await client.query(
      `SELECT
         m.id,
         m.code,
         m.name,
         m.name_en,
         m.description,
         m.category,
         m.is_core,
         m.is_active,
         m.sort_order,
         COALESCE(
           (SELECT json_agg(
                     json_build_object(
                       'module_id', d.id,
                       'code', d.code,
                       'name', d.name,
                       'dependency_type', md.dependency_type
                     )
                     ORDER BY d.sort_order ASC
                   )
            FROM module_dependencies md
            JOIN modules d ON d.id = md.depends_on_module_id
            WHERE md.module_id = m.id),
           '[]'::json
         ) AS dependencies
       FROM modules m
       WHERE m.is_active = TRUE
       ORDER BY m.sort_order ASC, m.name ASC`
    );
    return rows;
  }

  static async getIndustryPresets(industryId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         imp.industry_id,
         imp.module_id,
         m.code AS module_code,
         m.name AS module_name,
         m.name_en AS module_name_en,
         m.category,
         m.is_core,
         imp.inclusion_level,
         imp.default_config
       FROM industry_module_presets imp
       JOIN modules m ON m.id = imp.module_id
       WHERE imp.industry_id = $1
         AND m.is_active = TRUE
       ORDER BY m.sort_order ASC`,
      [industryId]
    );
    return rows;
  }

  static async getCompanyIndustries(companyId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         ci.id,
         ci.industry_id,
         ci.is_primary,
         ci.created_at,
         i.code,
         i.name,
         i.name_en,
         i.description,
         i.icon
       FROM company_industries ci
       JOIN industries i ON i.id = ci.industry_id
       WHERE ci.company_id = $1
       ORDER BY ci.is_primary DESC, i.sort_order ASC`,
      [companyId]
    );
    return rows;
  }

  static async replaceCompanyIndustries(companyId, industryIds, primaryIndustryId, userId, client = pool) {
    await client.query(
      `DELETE FROM company_industries
       WHERE company_id = $1 AND NOT (industry_id = ANY($2::uuid[]))`,
      [companyId, industryIds]
    );

    await client.query(
      `UPDATE company_industries
       SET is_primary = FALSE
       WHERE company_id = $1`,
      [companyId]
    );

    for (const indId of industryIds) {
      await client.query(
        `INSERT INTO company_industries (company_id, industry_id, is_primary, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, industry_id)
         DO UPDATE SET is_primary = EXCLUDED.is_primary`,
        [companyId, indId, indId === primaryIndustryId, userId]
      );
    }
  }

  static async applyIndustryPresetsFn(companyId, industryId, userId, client = pool) {
    const { rows } = await client.query(
      `SELECT public.fn_apply_industry_presets($1, $2, $3) AS applied_count`,
      [companyId, industryId, userId]
    );
    return Number(rows[0]?.applied_count || 0);
  }

  static async getCompanyModules(companyId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         m.id AS module_id,
         m.code,
         m.name,
         m.name_en,
         m.description,
         m.category,
         m.is_core,
         m.sort_order,
         COALESCE(cm.is_enabled, FALSE) AS is_enabled,
         cm.activation_source,
         COALESCE(cm.config, '{}'::jsonb) AS config,
         cm.enabled_at,
         cm.disabled_at,
         COALESCE(
           (SELECT json_agg(
                     json_build_object(
                       'module_id', d.id,
                       'code', d.code,
                       'name', d.name,
                       'dependency_type', md.dependency_type
                     )
                   )
            FROM module_dependencies md
            JOIN modules d ON d.id = md.depends_on_module_id
            WHERE md.module_id = m.id),
           '[]'::json
         ) AS dependencies
       FROM modules m
       LEFT JOIN company_modules cm
         ON cm.module_id = m.id AND cm.company_id = $1
       WHERE m.is_active = TRUE
       ORDER BY m.sort_order ASC, m.name ASC`,
      [companyId]
    );
    return rows;
  }

  static async getEnabledModuleCodes(companyId, client = pool) {
    const { rows } = await client.query(
      `SELECT m.code
       FROM company_modules cm
       JOIN modules m ON m.id = cm.module_id
       WHERE cm.company_id = $1
         AND m.is_active = TRUE
         AND cm.is_enabled = TRUE
       ORDER BY m.sort_order ASC`,
      [companyId]
    );
    return rows.map((r) => r.code);
  }

  static async findModuleByCode(code, client = pool) {
    const { rows } = await client.query(
      `SELECT id, code, name, name_en, category, is_core, is_active
       FROM modules
       WHERE code = $1`,
      [code]
    );
    return rows[0] || null;
  }

  static async findRequiredDependenciesRecursive(moduleId, companyId, client = pool) {
    const { rows } = await client.query(
      `WITH RECURSIVE deps AS (
         SELECT md.depends_on_module_id AS dep_id
         FROM module_dependencies md
         WHERE md.module_id = $1 AND md.dependency_type = 'required'
         UNION
         SELECT md2.depends_on_module_id
         FROM module_dependencies md2
         JOIN deps d ON d.dep_id = md2.module_id
         WHERE md2.dependency_type = 'required'
       )
       SELECT m.id, m.code, m.name, m.is_core, COALESCE(cm.is_enabled, FALSE) AS is_enabled
       FROM deps
       JOIN modules m ON m.id = deps.dep_id
       LEFT JOIN company_modules cm ON cm.module_id = m.id AND cm.company_id = $2
       WHERE m.is_active = TRUE`,
      [moduleId, companyId]
    );
    return rows;
  }

  static async findEnabledDependents(moduleId, companyId, client = pool) {
    const { rows } = await client.query(
      `SELECT m.code, m.name
       FROM module_dependencies md
       JOIN modules m ON m.id = md.module_id
       JOIN company_modules cm ON cm.module_id = m.id AND cm.company_id = $1
       WHERE md.depends_on_module_id = $2
         AND md.dependency_type = 'required'
         AND cm.is_enabled = TRUE`,
      [companyId, moduleId]
    );
    return rows;
  }

  static async setCompanyModuleState(
    { companyId, moduleId, isEnabled, activationSource, config = {}, userId = null },
    client = pool
  ) {
    const { rows } = await client.query(
      `INSERT INTO company_modules (
         company_id, module_id, is_enabled, activation_source, config, enabled_by, enabled_at, disabled_at
       )
       VALUES (
         $1, $2, $3, $4, $5::jsonb, $6,
         CASE WHEN $3 THEN NOW() ELSE NULL END,
         CASE WHEN $3 THEN NULL ELSE NOW() END
       )
       ON CONFLICT (company_id, module_id)
       DO UPDATE SET
         is_enabled = EXCLUDED.is_enabled,
         activation_source = COALESCE(EXCLUDED.activation_source, company_modules.activation_source),
         config = CASE
           WHEN $3 AND $5::jsonb = '{}'::jsonb THEN company_modules.config
           WHEN $3 THEN $5::jsonb
           ELSE company_modules.config
         END,
         enabled_by = CASE WHEN EXCLUDED.is_enabled THEN EXCLUDED.enabled_by ELSE company_modules.enabled_by END,
         enabled_at = CASE WHEN EXCLUDED.is_enabled THEN NOW() ELSE company_modules.enabled_at END,
         disabled_at = CASE WHEN EXCLUDED.is_enabled THEN NULL ELSE NOW() END
       RETURNING *`,
      [companyId, moduleId, isEnabled, activationSource, JSON.stringify(config || {}), userId]
    );
    return rows[0];
  }

  static async updateCompanyModuleConfig(companyId, moduleId, config, client = pool) {
    const { rows } = await client.query(
      `UPDATE company_modules
       SET config = $1::jsonb
       WHERE company_id = $2 AND module_id = $3
       RETURNING *`,
      [JSON.stringify(config || {}), companyId, moduleId]
    );
    return rows[0] || null;
  }
}

module.exports = ModuleModel;