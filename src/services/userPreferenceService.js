// services/userPreferenceService.js
const { pool } = require('../config/pool');

const DEFAULT_PREFERENCES = {
  theme_mode: 'system',
  language: 'ar',
  sidebar_collapsed: false,
  table_density: 'comfortable',
  pinned_routes: [],
  dashboard_widgets: {},
  shortcuts_enabled: true,
  sound_enabled: false,
  onboarding_dismissed: false,
};

async function getMyPreferences(userId) {
  const { rows } = await pool.query(
    `SELECT * FROM user_preferences WHERE user_id = $1`,
    [userId]
  );
  if (!rows.length) {
    return { user_id: userId, ...DEFAULT_PREFERENCES };
  }
  return rows[0];
}

async function upsertMyPreferences(userId, payload) {
  const current = await getMyPreferences(userId);

  const next = {
    theme_mode: payload.theme_mode ?? current.theme_mode,
    language: payload.language ?? current.language,
    sidebar_collapsed: payload.sidebar_collapsed ?? current.sidebar_collapsed,
    table_density: payload.table_density ?? current.table_density,
    pinned_routes: payload.pinned_routes ?? current.pinned_routes,
    dashboard_widgets: payload.dashboard_widgets ?? current.dashboard_widgets,
    shortcuts_enabled: payload.shortcuts_enabled ?? current.shortcuts_enabled,
    sound_enabled: payload.sound_enabled ?? current.sound_enabled,
    onboarding_dismissed: payload.onboarding_dismissed ?? current.onboarding_dismissed,
  };

  const { rows } = await pool.query(
    `INSERT INTO user_preferences (
       user_id, theme_mode, language, sidebar_collapsed, table_density,
       pinned_routes, dashboard_widgets, shortcuts_enabled, sound_enabled, onboarding_dismissed
     )
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)
     ON CONFLICT (user_id) DO UPDATE SET
       theme_mode = EXCLUDED.theme_mode,
       language = EXCLUDED.language,
       sidebar_collapsed = EXCLUDED.sidebar_collapsed,
       table_density = EXCLUDED.table_density,
       pinned_routes = EXCLUDED.pinned_routes,
       dashboard_widgets = EXCLUDED.dashboard_widgets,
       shortcuts_enabled = EXCLUDED.shortcuts_enabled,
       sound_enabled = EXCLUDED.sound_enabled,
       onboarding_dismissed = EXCLUDED.onboarding_dismissed
     RETURNING *`,
    [
      userId,
      next.theme_mode,
      next.language,
      Boolean(next.sidebar_collapsed),
      next.table_density,
      JSON.stringify(next.pinned_routes || []),
      JSON.stringify(next.dashboard_widgets || {}),
      Boolean(next.shortcuts_enabled),
      Boolean(next.sound_enabled),
      Boolean(next.onboarding_dismissed),
    ]
  );

  return rows[0];
}

module.exports = { getMyPreferences, upsertMyPreferences };