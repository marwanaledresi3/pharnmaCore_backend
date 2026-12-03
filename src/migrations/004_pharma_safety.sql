-- ============================================================================
-- 004: Pharma Safety — تطبيع التفاعلات الدوائية + فحص السلة + إقرار الصيدلي
-- لا يمسّ أي جدول قديم (عدا pos_transactions الجديد في 003)
-- ============================================================================
BEGIN;

-- ═══════════════════════════════════════════════════════════════
-- 1) قاموس المواد الفعالة (عالمي مثل global_products)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pharma_ingredients (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    canonical_name varchar(200) NOT NULL,          -- مفتاح مطبّع (lower/unaccent)
    display_name   varchar(200) NOT NULL,
    display_name_ar varchar(200),
    aliases        text[] DEFAULT '{}' NOT NULL,   -- كل الأسماء المطبّعة
    aliases_text   text,                           -- للأبحث trigram
    atc_codes      text[] DEFAULT '{}' NOT NULL,
    ingredient_class varchar(150),
    is_controlled  boolean DEFAULT false NOT NULL,
    notes text,
    created_by_company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    updated_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT pharma_ing_canon_unique UNIQUE (canonical_name),
    CONSTRAINT pharma_ing_canon_not_empty CHECK (btrim(canonical_name) <> '')
);

CREATE INDEX IF NOT EXISTS idx_pharma_ing_canon_trgm
    ON public.pharma_ingredients USING gin (canonical_name public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pharma_ing_alias_trgm
    ON public.pharma_ingredients USING gin (aliases_text public.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_pharma_ing_aliases
    ON public.pharma_ingredients USING gin (aliases);
CREATE INDEX IF NOT EXISTS idx_pharma_ing_atc
    ON public.pharma_ingredients USING gin (atc_codes);

-- ═══════════════════════════════════════════════════════════════
-- 2) ربط المنتجات بالمواد (كتالوج عالمي أو منتج محلي)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pharma_product_ingredients (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id uuid REFERENCES public.companies(id) ON DELETE CASCADE,
    global_product_id uuid REFERENCES public.global_products(id) ON DELETE CASCADE,
    product_id uuid REFERENCES public.products(id) ON DELETE CASCADE,
    ingredient_id uuid NOT NULL REFERENCES public.pharma_ingredients(id) ON DELETE RESTRICT,
    strength varchar(50),
    is_primary boolean DEFAULT false NOT NULL,
    source varchar(20) DEFAULT 'catalog' NOT NULL,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT ppi_scope_check CHECK (
        (global_product_id IS NOT NULL AND product_id IS NULL AND company_id IS NULL)
        OR (product_id IS NOT NULL AND company_id IS NOT NULL)
    ),
    CONSTRAINT ppi_source_check CHECK (source IN ('catalog','ingest','manual'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ppi_global
    ON public.pharma_product_ingredients(global_product_id, ingredient_id)
    WHERE global_product_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_ppi_product
    ON public.pharma_product_ingredients(product_id, ingredient_id)
    WHERE product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ppi_ingredient ON public.pharma_product_ingredients(ingredient_id);

-- ═══════════════════════════════════════════════════════════════
-- 3) مصفوفة قواعد التفاعل (مادة×مادة أو فئة ATC×فئة)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pharma_interaction_rules (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    rule_type varchar(20) DEFAULT 'ingredient' NOT NULL,
    ingredient_a_id uuid REFERENCES public.pharma_ingredients(id) ON DELETE CASCADE,
    ingredient_b_id uuid REFERENCES public.pharma_ingredients(id) ON DELETE CASCADE,
    atc_a varchar(20),
    atc_b varchar(20),
    severity varchar(20) DEFAULT 'moderate' NOT NULL,
    action varchar(30) DEFAULT 'monitor' NOT NULL,
    mechanism text,
    description text,
    description_ar text,
    raw_severity varchar(50),
    evidence_level varchar(20) DEFAULT 'probable' NOT NULL,
    source varchar(200),
    source_global_product_id uuid REFERENCES public.global_products(id) ON DELETE SET NULL,
    is_active boolean DEFAULT true NOT NULL,
    reviewed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    reviewed_at timestamptz,
    created_at timestamptz DEFAULT now() NOT NULL,
    updated_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT pir_type_check CHECK (rule_type IN ('ingredient','class')),
    CONSTRAINT pir_sev_check CHECK (severity IN ('contraindicated','major','moderate','minor','unknown')),
    CONSTRAINT pir_action_check CHECK (action IN ('avoid','use_alternative','monitor','adjust_dose','separate_timing','inform')),
    CONSTRAINT pir_evidence_check CHECK (evidence_level IN ('established','probable','suspected','theoretical')),
    CONSTRAINT pir_shape_check CHECK (
        (rule_type = 'ingredient' AND ingredient_a_id IS NOT NULL AND ingredient_b_id IS NOT NULL
         AND ingredient_a_id < ingredient_b_id AND atc_a IS NULL AND atc_b IS NULL)
        OR (rule_type = 'class' AND atc_a IS NOT NULL AND atc_b IS NOT NULL
            AND ingredient_a_id IS NULL AND ingredient_b_id IS NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_pir_ingredient_pair
    ON public.pharma_interaction_rules(ingredient_a_id, ingredient_b_id)
    WHERE rule_type = 'ingredient';
CREATE UNIQUE INDEX IF NOT EXISTS uq_pir_class_pair
    ON public.pharma_interaction_rules(atc_a, atc_b) WHERE rule_type = 'class';
CREATE INDEX IF NOT EXISTS idx_pir_a ON public.pharma_interaction_rules(ingredient_a_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_pir_b ON public.pharma_interaction_rules(ingredient_b_id) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_pir_severity ON public.pharma_interaction_rules(severity) WHERE is_active;

-- ═══════════════════════════════════════════════════════════════
-- 4) الأسماء التي لم تُحلّ (مراجعة بشرية — لا تُهمَل بصمت)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pharma_unresolved_interactions (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    global_product_id uuid NOT NULL REFERENCES public.global_products(id) ON DELETE CASCADE,
    raw_name varchar(300) NOT NULL,
    normalized_name varchar(300),
    raw_payload jsonb,
    best_guess_ingredient_id uuid REFERENCES public.pharma_ingredients(id) ON DELETE SET NULL,
    best_guess_score real,
    status varchar(20) DEFAULT 'pending' NOT NULL,
    resolved_ingredient_id uuid REFERENCES public.pharma_ingredients(id) ON DELETE SET NULL,
    resolved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    resolved_at timestamptz,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT pui_status_check CHECK (status IN ('pending','resolved','ignored')),
    CONSTRAINT pui_unique UNIQUE (global_product_id, normalized_name)
);
CREATE INDEX IF NOT EXISTS idx_pui_status ON public.pharma_unresolved_interactions(status, created_at DESC);

-- ═══════════════════════════════════════════════════════════════
-- 5) سجل الفحص + إقرار كل تنبيه (متطلب رقابي)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.pharma_safety_checks (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    check_number varchar(50) NOT NULL,
    source_type varchar(30) DEFAULT 'manual' NOT NULL,
    reference_id uuid,
    product_ids uuid[] NOT NULL,
    patient jsonb DEFAULT '{}' NOT NULL,
    result jsonb NOT NULL,
    max_severity varchar(20),
    has_blocking boolean DEFAULT false NOT NULL,
    decision varchar(20) DEFAULT 'cleared' NOT NULL,
    override_reason text,
    overridden_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    overridden_at timestamptz,
    performed_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    performed_at timestamptz DEFAULT now() NOT NULL,
    created_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT psc_unique UNIQUE (company_id, check_number),
    CONSTRAINT psc_decision_check CHECK (decision IN ('cleared','blocked','overridden')),
    CONSTRAINT psc_source_check CHECK (source_type IN ('manual','pos_transaction','sales_order','sales_quotation')),
    CONSTRAINT psc_override_check CHECK (decision <> 'overridden' OR (override_reason IS NOT NULL AND overridden_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_psc_company_date ON public.pharma_safety_checks(company_id, performed_at DESC);
CREATE INDEX IF NOT EXISTS idx_psc_ref ON public.pharma_safety_checks(source_type, reference_id);
CREATE INDEX IF NOT EXISTS idx_psc_blocking ON public.pharma_safety_checks(company_id, decision) WHERE decision <> 'cleared';

CREATE TABLE IF NOT EXISTS public.pharma_safety_alert_acks (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    check_id uuid NOT NULL REFERENCES public.pharma_safety_checks(id) ON DELETE CASCADE,
    alert_key varchar(64) NOT NULL,
    severity varchar(20) NOT NULL,
    note text,
    acknowledged_by uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    acknowledged_at timestamptz DEFAULT now() NOT NULL,
    CONSTRAINT psaa_unique UNIQUE (check_id, alert_key)
);
CREATE INDEX IF NOT EXISTS idx_psaa_check ON public.pharma_safety_alert_acks(check_id);

-- ربط المعاملة بالفحص (جدول POS الجديد فقط)
ALTER TABLE public.pos_transactions ADD COLUMN IF NOT EXISTS pharma_check_id uuid;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='pos_tx_pharma_check_fkey') THEN
    ALTER TABLE public.pos_transactions ADD CONSTRAINT pos_tx_pharma_check_fkey
      FOREIGN KEY (pharma_check_id) REFERENCES public.pharma_safety_checks(id) ON DELETE SET NULL;
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════
-- 6) دوال التطبيع
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_pharma_norm(p_text text)
RETURNS text LANGUAGE sql STABLE PARALLEL SAFE
SET search_path TO 'public','pg_temp' AS $$
  SELECT NULLIF(btrim(regexp_replace(
    regexp_replace(
      regexp_replace(
        lower(public.unaccent(COALESCE(p_text,''))),
        '\m[0-9]+([.,][0-9]+)?\s*(mg|mcg|g|gm|ml|iu|units?|%|mg/ml|mg/5ml)\M', ' ', 'gi'),
      '[\(\)\[\]\{\},;/\+\-–—.:•\|_]+', ' ', 'g'),
    '\s+', ' ', 'g')), '')
$$;

CREATE OR REPLACE FUNCTION public.fn_pharma_split_ingredients(p_text text)
RETURNS text[] LANGUAGE sql STABLE
SET search_path TO 'public','pg_temp' AS $$
  SELECT COALESCE(array_agg(DISTINCT n), ARRAY[]::text[])
  FROM (
    SELECT public.fn_pharma_norm(part) AS n
    FROM regexp_split_to_table(COALESCE(p_text,''),
         '\s*(?:\+|/|,|;|\||\mand\b|\mwith\b|\mplus\b|مع)\s*') AS part
  ) t
  WHERE n IS NOT NULL AND length(n) >= 3
$$;

CREATE OR REPLACE FUNCTION public.fn_pharma_sev_rank(p_sev text)
RETURNS int LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_sev
    WHEN 'contraindicated' THEN 4 WHEN 'major' THEN 3
    WHEN 'moderate' THEN 2 WHEN 'unknown' THEN 2
    WHEN 'minor' THEN 1 ELSE 0 END
$$;

CREATE OR REPLACE FUNCTION public.fn_pharma_ensure_ingredient(
    p_name text, p_atc text DEFAULT NULL, p_company_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql
SET search_path TO 'public','pg_temp' AS $$
DECLARE v_norm text; v_id uuid;
BEGIN
  v_norm := public.fn_pharma_norm(p_name);
  IF v_norm IS NULL OR length(v_norm) < 3 THEN RETURN NULL; END IF;

  SELECT id INTO v_id FROM pharma_ingredients WHERE canonical_name = v_norm;
  IF v_id IS NOT NULL THEN
    IF p_atc IS NOT NULL THEN
      UPDATE pharma_ingredients
         SET atc_codes = (SELECT array_agg(DISTINCT x) FROM unnest(atc_codes || p_atc) x),
             updated_at = now()
       WHERE id = v_id AND NOT (p_atc = ANY(atc_codes));
    END IF;
    RETURN v_id;
  END IF;

  INSERT INTO pharma_ingredients
    (canonical_name, display_name, aliases, aliases_text, atc_codes, created_by_company_id)
  VALUES (v_norm, btrim(p_name), ARRAY[v_norm], v_norm,
          CASE WHEN p_atc IS NULL THEN '{}' ELSE ARRAY[p_atc] END, p_company_id)
  ON CONFLICT (canonical_name) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN SELECT id INTO v_id FROM pharma_ingredients WHERE canonical_name = v_norm; END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.fn_pharma_resolve_ingredient(
    p_name text, p_min_sim real DEFAULT 0.45
) RETURNS uuid LANGUAGE plpgsql STABLE
SET search_path TO 'public','pg_temp' AS $$
DECLARE v_norm text; v_id uuid;
BEGIN
  v_norm := public.fn_pharma_norm(p_name);
  IF v_norm IS NULL OR length(v_norm) < 3 THEN RETURN NULL; END IF;

  SELECT id INTO v_id FROM pharma_ingredients WHERE canonical_name = v_norm LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  SELECT id INTO v_id FROM pharma_ingredients WHERE v_norm = ANY(aliases) LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  SELECT id INTO v_id
    FROM pharma_ingredients
   WHERE similarity(canonical_name, v_norm) >= p_min_sim
      OR similarity(COALESCE(aliases_text,''), v_norm) >= p_min_sim
   ORDER BY GREATEST(similarity(canonical_name, v_norm),
                     similarity(COALESCE(aliases_text,''), v_norm)) DESC
   LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  -- أخيراً: عبر اسم المنتج التجاري في الكتالوج
  SELECT ppi.ingredient_id INTO v_id
    FROM global_products gp
    JOIN pharma_product_ingredients ppi ON ppi.global_product_id = gp.id
   WHERE gp.status = 'active'
     AND (similarity(public.fn_pharma_norm(gp.name), v_norm) >= p_min_sim
       OR similarity(public.fn_pharma_norm(COALESCE(gp.name_en,'')), v_norm) >= p_min_sim
       OR similarity(public.fn_pharma_norm(COALESCE(gp.scientific_name,'')), v_norm) >= p_min_sim)
   ORDER BY ppi.is_primary DESC,
            GREATEST(similarity(public.fn_pharma_norm(gp.name), v_norm),
                     similarity(public.fn_pharma_norm(COALESCE(gp.name_en,'')), v_norm)) DESC
   LIMIT 1;
  RETURN v_id;
END $$;

-- ═══════════════════════════════════════════════════════════════
-- 7) استيراد التفاعلات من الكتالوج العالمي
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_pharma_ingest_global_interactions(
    p_global_product_id uuid DEFAULT NULL,
    p_min_sim real DEFAULT 0.45
) RETURNS jsonb LANGUAGE plpgsql
SET search_path TO 'public','pg_temp' AS $$
DECLARE
  gp RECORD; elem jsonb; own_ing uuid[]; ing uuid; target uuid;
  v_name text; v_sev text; v_act text; v_raw_sev text;
  a uuid; b uuid; v_best uuid; v_score real;
  c_products int := 0; c_rules int := 0; c_unresolved int := 0; c_links int := 0;
BEGIN
  FOR gp IN
    SELECT id, name, atc_code, active_ingredient, composition, drug_interactions, is_verified
      FROM global_products
     WHERE status = 'active'
       AND (p_global_product_id IS NULL OR id = p_global_product_id)
       AND (active_ingredient IS NOT NULL OR composition IS NOT NULL)
  LOOP
    c_products := c_products + 1;
    own_ing := ARRAY[]::uuid[];

    FOREACH v_name IN ARRAY public.fn_pharma_split_ingredients(gp.active_ingredient) LOOP
      ing := public.fn_pharma_ensure_ingredient(v_name, gp.atc_code);
      IF ing IS NOT NULL THEN own_ing := array_append(own_ing, ing); END IF;
    END LOOP;

    IF jsonb_typeof(gp.composition) = 'array' THEN
      FOR elem IN SELECT * FROM jsonb_array_elements(gp.composition) LOOP
        v_name := COALESCE(elem->>'ingredient', elem->>'name', elem->>'substance');
        ing := public.fn_pharma_ensure_ingredient(v_name, gp.atc_code);
        IF ing IS NOT NULL THEN own_ing := array_append(own_ing, ing); END IF;
      END LOOP;
    END IF;

    own_ing := (SELECT array_agg(DISTINCT x) FROM unnest(own_ing) x);
    IF own_ing IS NULL OR array_length(own_ing,1) = 0 THEN CONTINUE; END IF;

    INSERT INTO pharma_product_ingredients (global_product_id, ingredient_id, is_primary, source)
    SELECT gp.id, x, (ord = 1), 'ingest'
      FROM unnest(own_ing) WITH ORDINALITY AS t(x, ord)
    ON CONFLICT (global_product_id, ingredient_id) WHERE global_product_id IS NOT NULL
    DO NOTHING;
    c_links := c_links + array_length(own_ing,1);

    IF jsonb_typeof(gp.drug_interactions) <> 'array' THEN CONTINUE; END IF;

    FOR elem IN SELECT * FROM jsonb_array_elements(gp.drug_interactions) LOOP
      v_name := CASE jsonb_typeof(elem)
        WHEN 'string' THEN elem #>> '{}'
        ELSE COALESCE(elem->>'drug', elem->>'ingredient', elem->>'name',
                      elem->>'substance', elem->>'active_ingredient') END;
      CONTINUE WHEN v_name IS NULL OR btrim(v_name) = '';

      v_raw_sev := lower(COALESCE(elem->>'severity', elem->>'level', ''));
      v_sev := CASE
        WHEN v_raw_sev ~ 'contra|forbidden|prohibit' THEN 'contraindicated'
        WHEN v_raw_sev ~ 'major|severe|critical|high|significant|serious' THEN 'major'
        WHEN v_raw_sev ~ 'minor|low|mild|minimal' THEN 'minor'
        WHEN v_raw_sev ~ 'moderate|medium' THEN 'moderate'
        ELSE 'moderate' END;

      v_act := lower(COALESCE(elem->>'action', elem->>'recommendation', elem->>'management', ''));
      v_act := CASE
        WHEN v_act ~ 'avoid|contra|do not|must not|prohibit' THEN 'avoid'
        WHEN v_act ~ 'alternat|substitut|replace' THEN 'use_alternative'
        WHEN v_act ~ 'dose|adjust|reduce' THEN 'adjust_dose'
        WHEN v_act ~ 'separat|spac|interval|hour' THEN 'separate_timing'
        WHEN v_act ~ 'monitor|caution|watch|observe' THEN 'monitor'
        ELSE 'inform' END;
      IF v_sev = 'contraindicated' THEN v_act := 'avoid'; END IF;

      target := public.fn_pharma_resolve_ingredient(v_name, p_min_sim);

      IF target IS NULL THEN
        SELECT id, GREATEST(similarity(canonical_name, public.fn_pharma_norm(v_name)),
                            similarity(COALESCE(aliases_text,''), public.fn_pharma_norm(v_name)))
          INTO v_best, v_score
          FROM pharma_ingredients
         ORDER BY 2 DESC LIMIT 1;

        INSERT INTO pharma_unresolved_interactions
          (global_product_id, raw_name, normalized_name, raw_payload, best_guess_ingredient_id, best_guess_score)
        VALUES (gp.id, left(v_name,300), public.fn_pharma_norm(v_name), elem, v_best, v_score)
        ON CONFLICT (global_product_id, normalized_name) DO NOTHING;
        c_unresolved := c_unresolved + 1;
        CONTINUE;
      END IF;

      FOREACH a IN ARRAY own_ing LOOP
        CONTINUE WHEN a = target;
        b := target;
        IF a > b THEN DECLARE t uuid; BEGIN t := a; a := b; b := t; END; END IF;

        INSERT INTO pharma_interaction_rules
          (rule_type, ingredient_a_id, ingredient_b_id, severity, action,
           mechanism, description, raw_severity, evidence_level, source, source_global_product_id)
        VALUES ('ingredient', a, b, v_sev, v_act,
                elem->>'mechanism',
                COALESCE(elem->>'description', elem->>'effect', elem->>'note'),
                NULLIF(v_raw_sev,''),
                CASE WHEN gp.is_verified THEN 'probable' ELSE 'suspected' END,
                'global_products.drug_interactions', gp.id)
        ON CONFLICT (ingredient_a_id, ingredient_b_id) WHERE rule_type = 'ingredient'
        DO UPDATE SET
          severity = CASE WHEN public.fn_pharma_sev_rank(EXCLUDED.severity)
                             > public.fn_pharma_sev_rank(pharma_interaction_rules.severity)
                          THEN EXCLUDED.severity ELSE pharma_interaction_rules.severity END,
          mechanism   = COALESCE(pharma_interaction_rules.mechanism, EXCLUDED.mechanism),
          description = COALESCE(pharma_interaction_rules.description, EXCLUDED.description),
          updated_at  = now();
        c_rules := c_rules + 1;
      END LOOP;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object('products_scanned', c_products, 'ingredient_links', c_links,
                            'rules_upserted', c_rules, 'unresolved', c_unresolved);
END $$;

-- ═══════════════════════════════════════════════════════════════
-- 8) دالة الفحص الرئيسية
-- ═══════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.fn_pharma_check_interactions(
    p_company_id uuid,
    p_product_ids uuid[],
    p_patient jsonb DEFAULT '{}'::jsonb,
    p_source_type varchar DEFAULT 'manual',
    p_reference_id uuid DEFAULT NULL,
    p_actor_id uuid DEFAULT NULL,
    p_persist boolean DEFAULT true
) RETURNS jsonb LANGUAGE plpgsql
SET search_path TO 'public','pg_temp' AS $$
DECLARE
  s jsonb; v_block_sev text; v_block_rank int; v_min_sim real;
  v_max_sev text; v_blocking boolean; v_decision text;
  v_alerts jsonb; v_items jsonb; v_result jsonb;
  v_check_id uuid; v_num text; v_seq bigint;
  v_preg boolean; v_lact boolean;
BEGIN
  SELECT jsonb_object_agg(key, value) INTO s FROM settings WHERE company_id = p_company_id;
  s := COALESCE(s, '{}'::jsonb);
  v_block_sev := COALESCE(s->>'pharma_interaction_block_severity', 'major');
  v_block_rank := CASE v_block_sev WHEN 'never' THEN 99 ELSE public.fn_pharma_sev_rank(v_block_sev) END;
  v_min_sim := COALESCE((s->>'pharma_ingredient_match_similarity')::real, 0.6);
  v_preg := lower(COALESCE(p_patient->>'pregnant','false')) IN ('true','1','yes');
  v_lact := lower(COALESCE(p_patient->>'lactating','false')) IN ('true','1','yes');

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.tt_ph_items (
    product_id uuid, name text, gp_id uuid, atc text, ther_class text, ing uuid[],
    req_rx boolean, controlled boolean, black_box text,
    contra jsonb, disease jsonb, preg jsonb
  ) ON COMMIT DROP;
  TRUNCATE pg_temp.tt_ph_items;

  CREATE TEMP TABLE IF NOT EXISTS pg_temp.tt_ph_alerts (
    alert_key text, kind text, severity text, action text,
    product_a uuid, product_b uuid, name_a text, name_b text,
    ingredient_a text, ingredient_b text, title text, detail text,
    rule_id uuid, source text, evidence text
  ) ON COMMIT DROP;
  TRUNCATE pg_temp.tt_ph_alerts;

  INSERT INTO pg_temp.tt_ph_items
  SELECT p.id, p.name, gp.id, gp.atc_code, gp.therapeutic_class,
         COALESCE(mi.ing, gi.ing, ARRAY[]::uuid[]),
         COALESCE(gp.requires_prescription,false), COALESCE(gp.is_controlled,false),
         gp.black_box_warning, gp.contraindications, gp.disease_interactions, gp.pregnancy_lactation
    FROM products p
    LEFT JOIN global_products gp ON gp.id = p.global_product_id
    LEFT JOIN LATERAL (SELECT array_agg(ingredient_id) ing FROM pharma_product_ingredients
                        WHERE product_id = p.id AND company_id = p.company_id) mi ON true
    LEFT JOIN LATERAL (SELECT array_agg(ingredient_id) ing FROM pharma_product_ingredients
                        WHERE global_product_id = p.global_product_id) gi ON true
   WHERE p.company_id = p_company_id AND p.id = ANY(p_product_ids);

  -- (أ) تفاعل مادة × مادة
  INSERT INTO pg_temp.tt_ph_alerts
  SELECT md5('int:'||r.id||':'||a.product_id||':'||b.product_id),
         'drug_interaction', r.severity, r.action,
         a.product_id, b.product_id, a.name, b.name,
         ia.display_name, ib.display_name,
         ia.display_name||' + '||ib.display_name,
         COALESCE(r.description_ar, r.description, r.mechanism),
         r.id, r.source, r.evidence_level
    FROM pg_temp.tt_ph_items a
    JOIN pg_temp.tt_ph_items b ON a.product_id < b.product_id
    JOIN LATERAL unnest(a.ing) x(id) ON true
    JOIN LATERAL unnest(b.ing) y(id) ON true
    JOIN pharma_interaction_rules r
      ON r.is_active AND r.rule_type = 'ingredient'
     AND r.ingredient_a_id = LEAST(x.id, y.id)
     AND r.ingredient_b_id = GREATEST(x.id, y.id)
    JOIN pharma_ingredients ia ON ia.id = x.id
    JOIN pharma_ingredients ib ON ib.id = y.id
   WHERE x.id <> y.id;

  -- (ب) تفاعل فئة ATC × فئة
  INSERT INTO pg_temp.tt_ph_alerts
  SELECT md5('cls:'||r.id||':'||a.product_id||':'||b.product_id),
         'drug_interaction', r.severity, r.action,
         a.product_id, b.product_id, a.name, b.name,
         'فئة '||r.atc_a, 'فئة '||r.atc_b,
         'تفاعل بين فئتين دوائيتين ('||r.atc_a||' + '||r.atc_b||')',
         COALESCE(r.description_ar, r.description, r.mechanism),
         r.id, r.source, r.evidence_level
    FROM pg_temp.tt_ph_items a
    JOIN pg_temp.tt_ph_items b ON a.product_id < b.product_id
    JOIN pharma_interaction_rules r
      ON r.is_active AND r.rule_type = 'class'
     AND a.atc IS NOT NULL AND b.atc IS NOT NULL
     AND ((a.atc LIKE r.atc_a||'%' AND b.atc LIKE r.atc_b||'%')
       OR (a.atc LIKE r.atc_b||'%' AND b.atc LIKE r.atc_a||'%'));

  -- (ج) تكرار نفس المادة الفعالة
  IF COALESCE((s->>'pharma_check_duplicate_ingredient')::boolean, true) THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('dup:'||i.id||':'||a.product_id||':'||b.product_id),
           'duplicate_ingredient', 'major', 'use_alternative',
           a.product_id, b.product_id, a.name, b.name,
           i.display_name, i.display_name,
           'نفس المادة الفعالة: '||i.display_name,
           'خطر الجرعة الزائدة — المادة موجودة في أكثر من منتج', NULL, 'system', 'established'
      FROM pg_temp.tt_ph_items a
      JOIN pg_temp.tt_ph_items b ON a.product_id < b.product_id
      JOIN LATERAL unnest(a.ing) x(id) ON true
      JOIN LATERAL unnest(b.ing) y(id) ON y.id = x.id
      JOIN pharma_ingredients i ON i.id = x.id;
  END IF;

  -- (د) تكرار الفئة العلاجية
  IF COALESCE((s->>'pharma_check_therapeutic_duplication')::boolean, true) THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('ther:'||a.product_id||':'||b.product_id),
           'therapeutic_duplication', 'moderate', 'monitor',
           a.product_id, b.product_id, a.name, b.name, NULL, NULL,
           'تكرار نفس الفئة العلاجية ('||left(a.atc,5)||')',
           'منتجان من نفس الفئة — راجع الحاجة العلاجية', NULL, 'system', 'probable'
      FROM pg_temp.tt_ph_items a
      JOIN pg_temp.tt_ph_items b ON a.product_id < b.product_id
     WHERE a.atc IS NOT NULL AND left(a.atc,5) = left(b.atc,5)
       AND NOT EXISTS (SELECT 1 FROM pg_temp.tt_ph_alerts t
                        WHERE t.kind = 'duplicate_ingredient'
                          AND t.product_a = a.product_id AND t.product_b = b.product_id);
  END IF;

  -- (هـ) حساسية المريض
  IF COALESCE((s->>'pharma_check_allergies')::boolean, true)
     AND jsonb_typeof(p_patient->'allergies') = 'array' THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('alg:'||i.id||':'||a.product_id||':'||al.v),
           'allergy', 'contraindicated', 'avoid',
           a.product_id, NULL, a.name, NULL, i.display_name, al.v,
           'حساسية مسجّلة: '||i.display_name,
           'المريض لديه حساسية من هذه المادة — ممنوع الصرف', NULL, 'patient', 'established'
      FROM pg_temp.tt_ph_items a
      CROSS JOIN LATERAL jsonb_array_elements_text(p_patient->'allergies') al(v)
      JOIN pharma_ingredients i
        ON i.id = ANY(a.ing)
       AND (public.fn_pharma_norm(al.v) = i.canonical_name
         OR public.fn_pharma_norm(al.v) = ANY(i.aliases)
         OR similarity(i.canonical_name, public.fn_pharma_norm(al.v)) >= v_min_sim);
  END IF;

  -- (و) موانع الاستعمال مقابل أمراض المريض
  IF COALESCE((s->>'pharma_check_contraindications')::boolean, true)
     AND jsonb_typeof(p_patient->'conditions') = 'array' THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('ci:'||a.product_id||':'||cond.v||':'||left(COALESCE(ce.elem->>'condition',''),40)),
           'contraindication',
           CASE WHEN lower(COALESCE(ce.elem->>'severity','')) ~ 'absolute|contra' THEN 'contraindicated' ELSE 'major' END,
           'use_alternative', a.product_id, NULL, a.name, NULL, NULL, cond.v,
           'مانع استعمال: '||COALESCE(ce.elem->>'condition',''),
           COALESCE(ce.elem->>'note', ce.elem->>'reason', 'يتعارض مع حالة المريض المسجّلة'),
           NULL, 'global_products.contraindications', 'probable'
      FROM pg_temp.tt_ph_items a
      CROSS JOIN LATERAL jsonb_array_elements_text(p_patient->'conditions') cond(v)
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(a.contra)='array' THEN a.contra ELSE '[]'::jsonb END) ce(elem)
     WHERE similarity(public.fn_pharma_norm(COALESCE(ce.elem->>'condition','')),
                      public.fn_pharma_norm(cond.v)) >= 0.55;
  END IF;

  -- (ز) الحمل والرضاعة
  IF COALESCE((s->>'pharma_warn_pregnancy')::boolean, true) AND (v_preg OR v_lact) THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('preg:'||a.product_id), 'pregnancy',
           CASE WHEN upper(COALESCE(a.preg->>'pregnancy_category','')) = 'X' THEN 'contraindicated' ELSE 'major' END,
           'use_alternative', a.product_id, NULL, a.name, NULL, NULL, NULL,
           'تحذير الحمل/الرضاعة — فئة '||upper(COALESCE(a.preg->>'pregnancy_category','?')),
           COALESCE(a.preg->>'breastfeeding', a.preg->>'note', 'راجع安全性 الحمل والرضاعة'),
           NULL, 'global_products.pregnancy_lactation', 'probable'
      FROM pg_temp.tt_ph_items a
     WHERE jsonb_typeof(a.preg) = 'object'
       AND ((v_preg AND upper(COALESCE(a.preg->>'pregnancy_category','')) IN ('D','X'))
         OR (v_lact AND COALESCE(a.preg->>'breastfeeding','') ~* 'avoid|contra|unsafe|not recommended'));
  END IF;

  -- (ح) الصندوق الأسود + الوصفة
  IF COALESCE((s->>'pharma_warn_black_box')::boolean, true) THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('bb:'||a.product_id), 'black_box', 'major', 'inform',
           a.product_id, NULL, a.name, NULL, NULL, NULL,
           'تحذير الصندوق الأسود (Black Box)', a.black_box,
           NULL, 'global_products.black_box_warning', 'established'
      FROM pg_temp.tt_ph_items a WHERE a.black_box IS NOT NULL AND btrim(a.black_box) <> '';
  END IF;

  IF COALESCE((s->>'pharma_require_prescription_flag')::boolean, true) THEN
    INSERT INTO pg_temp.tt_ph_alerts
    SELECT md5('rx:'||a.product_id), 'prescription_required',
           CASE WHEN a.controlled THEN 'major' ELSE 'moderate' END, 'inform',
           a.product_id, NULL, a.name, NULL, NULL, NULL,
           CASE WHEN a.controlled THEN 'دواء خاضع للرقابة — يتطلب وصفة موثّقة' ELSE 'يتطلب وصفة طبية' END,
           'تحقّق من الوصفة قبل الصرف', NULL, 'global_products', 'established'
      FROM pg_temp.tt_ph_items a WHERE a.req_rx OR a.controlled;
  END IF;

  -- التجميع
  SELECT COALESCE(jsonb_agg(to_jsonb(t) || jsonb_build_object(
           'blocking', (v_block_rank < 99 AND public.fn_pharma_sev_rank(t.severity) >= v_block_rank))
         ORDER BY public.fn_pharma_sev_rank(t.severity) DESC, t.kind), '[]'::jsonb)
    INTO v_alerts
    FROM (SELECT DISTINCT ON (alert_key) * FROM pg_temp.tt_ph_alerts
           ORDER BY alert_key, public.fn_pharma_sev_rank(severity) DESC) t;

  SELECT t.severity INTO v_max_sev
    FROM (SELECT DISTINCT ON (alert_key) * FROM pg_temp.tt_ph_alerts
           ORDER BY alert_key, public.fn_pharma_sev_rank(severity) DESC) t
   ORDER BY public.fn_pharma_sev_rank(t.severity) DESC LIMIT 1;

  v_blocking := EXISTS (SELECT 1 FROM jsonb_array_elements(v_alerts) e WHERE (e->>'blocking')::boolean);
  v_decision := CASE WHEN v_blocking THEN 'blocked' ELSE 'cleared' END;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'product_id', i.product_id, 'name', i.name, 'global_product_id', i.gp_id,
    'atc_code', i.atc, 'requires_prescription', i.req_rx, 'is_controlled', i.controlled,
    'ingredients', (SELECT jsonb_agg(pi.display_name) FROM pharma_ingredients pi WHERE pi.id = ANY(i.ing)),
    'mapped', (array_length(i.ing,1) > 0)
  )), '[]'::jsonb) INTO v_items FROM pg_temp.tt_ph_items i;

  v_result := jsonb_build_object(
    'items', v_items, 'alerts', v_alerts, 'patient', p_patient,
    'block_severity', v_block_sev,
    'summary', jsonb_build_object(
      'max_severity', v_max_sev, 'has_blocking', v_blocking, 'alert_count', jsonb_array_length(v_alerts),
      'unmapped_count', (SELECT count(*) FROM pg_temp.tt_ph_items WHERE array_length(ing,1) IS NULL),
      'counts', (SELECT jsonb_object_agg(severity, c) FROM (
                   SELECT severity, count(*) c FROM jsonb_array_elements(v_alerts) e
                   GROUP BY severity) q)
    ), 'checked_at', now());

  IF p_persist THEN
    INSERT INTO company_sequences (company_id, seq_name, next_value)
    VALUES (p_company_id, 'pharma_check', 2)
    ON CONFLICT (company_id, seq_name)
    DO UPDATE SET next_value = company_sequences.next_value + 1
    RETURNING next_value - 1 INTO v_seq;

    v_num := 'PSC-' || to_char(now(),'YYYYMMDD') || '-' || lpad(v_seq::text, 5, '0');

    INSERT INTO pharma_safety_checks
      (company_id, check_number, source_type, reference_id, product_ids, patient,
       result, max_severity, has_blocking, decision, performed_by)
    VALUES (p_company_id, v_num, p_source_type, p_reference_id, p_product_ids, p_patient,
            v_result, v_max_sev, v_blocking, v_decision, p_actor_id)
    RETURNING id INTO v_check_id;

    v_result := v_result || jsonb_build_object('check_id', v_check_id, 'check_number', v_num, 'decision', v_decision);
  END IF;

  RETURN v_result;
END $$;

-- ═══════════════════════════════════════════════════════════════
-- 9) الوحدة + الصلاحيات + الإعدادات
-- ═══════════════════════════════════════════════════════════════
INSERT INTO public.modules (code, name, name_en, description, category, is_core, is_active, sort_order)
VALUES ('pharma_safety','السلامة الدوائية','Pharma Safety',
        'فحص التفاعلات الدوائية وموانع الاستعمال قبل الصرف','industry',false,true,60)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.module_dependencies (module_id, depends_on_module_id, dependency_type)
SELECT m.id, d.id, 'recommended' FROM modules m, modules d
 WHERE m.code='pharma_safety' AND d.code='inventory'
ON CONFLICT DO NOTHING;

INSERT INTO public.permissions (code, name, module) VALUES
 ('pharma.view','عرض السلامة الدوائية','pharma_safety'),
 ('pharma.check','فحص التفاعلات الدوائية','pharma_safety'),
 ('pharma.override_interaction','تجاوز تحذير تفاعل دوائي','pharma_safety'),
 ('pharma.rules.view','عرض قواعد التفاعلات','pharma_safety'),
 ('pharma.rules.manage','إدارة قواعد التفاعلات','pharma_safety'),
 ('pharma.ingest','استيراد التفاعلات من الكتالوج','pharma_safety'),
 ('pharma.unresolved.view','عرض الأسماء غير المحلولة','pharma_safety'),
 ('pharma.unresolved.resolve','معالجة الأسماء غير المحلولة','pharma_safety'),
 ('pharma.reports.view','عرض تقارير السلامة الدوائية','pharma_safety')
ON CONFLICT (code) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_seed_company_pharma_settings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$
BEGIN
  INSERT INTO public.settings (company_id, key, value) VALUES
    (NEW.id,'pharma_safety_enabled',                  to_jsonb(true)),
    (NEW.id,'pharma_interaction_block_severity',      to_jsonb('major'::text)),
    (NEW.id,'pharma_interaction_require_override_reason', to_jsonb(true)),
    (NEW.id,'pharma_check_duplicate_ingredient',      to_jsonb(true)),
    (NEW.id,'pharma_check_therapeutic_duplication',   to_jsonb(true)),
    (NEW.id,'pharma_check_allergies',                 to_jsonb(true)),
    (NEW.id,'pharma_check_contraindications',         to_jsonb(true)),
    (NEW.id,'pharma_warn_pregnancy',                  to_jsonb(true)),
    (NEW.id,'pharma_warn_black_box',                  to_jsonb(true)),
    (NEW.id,'pharma_require_prescription_flag',       to_jsonb(true)),
    (NEW.id,'pharma_ingredient_match_similarity',     to_jsonb(0.6)),
    (NEW.id,'pharma_auto_check_on_pos',               to_jsonb(true)),
    (NEW.id,'pharma_log_all_checks',                  to_jsonb(true))
  ON CONFLICT (company_id, key) DO NOTHING;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_company_seed_pharma_settings ON public.companies;
CREATE TRIGGER trg_company_seed_pharma_settings
  AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION public.fn_seed_company_pharma_settings();

CREATE TRIGGER trg_pharma_ing_updated_at BEFORE UPDATE ON public.pharma_ingredients
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_pharma_rules_updated_at BEFORE UPDATE ON public.pharma_interaction_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_pharma_rules_audit AFTER INSERT OR UPDATE OR DELETE ON public.pharma_interaction_rules
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_pharma_checks_audit AFTER INSERT OR UPDATE ON public.pharma_safety_checks
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

COMMIT;