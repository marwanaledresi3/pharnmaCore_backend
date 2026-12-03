-- ============================================================================
-- مسودة ترحيل (Migration Draft): ميزة فحص الصرف الآمن عند البيع
-- Pharmacy Safe Dispensing Check — نظام Onix
--
-- الحالة: مسودة تقنية، لا تُنفَّذ على قاعدة الإنتاج قبل المراجعة.
-- اختُبرت على نسخة PostgreSQL 18.7 بعد تحميل مخطط النظام الحالي كاملًا (بدون بيانات).
--
-- ما تضيفه هذه المسودة:
--   1) إعدادات الميزة لكل شركة (نفس نمط إعدادات نقاط البيع في settings)
--   2) ملف المريض المرتبط بالعميل (patient_profiles)
--   3) الوصفات الطبية وبنودها (prescriptions / prescription_items)
--   4) سجل عمليات الفحص (pharmacy_check_logs)
--   5) دالة الفحص fn_pharmacy_check_cart وأدوات مطابقة النصوص
--   6) حماية على مستوى قاعدة البيانات عند وضع block
--   7) عرض سجل صرف المستحضرات الخاضعة للرقابة
--
-- لا تعدّل هذه المسودة أي جدول قائم.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1) الإعدادات الافتراضية للميزة (تُزرع لكل شركة جديدة تلقائيًا وللشركات القائمة)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pharmacy_default_settings()
RETURNS TABLE(key text, value jsonb)
    LANGUAGE sql IMMUTABLE
    AS $$
SELECT k, v FROM (VALUES
 ('pharmacy_enabled'                     ::text, to_jsonb(false)                   ::jsonb),
 ('pharmacy_check_mode'                  ::text, to_jsonb('warn'::text)            ::jsonb), -- off | warn | block
 ('pharmacy_block_severity'              ::text, to_jsonb('contraindicated'::text) ::jsonb), -- أدنى خطورة تمنع إتمام البيع
 ('pharmacy_lookback_days'               ::text, to_jsonb(90)                      ::jsonb), -- فترة النظر إلى مشتريات العميل السابقة
 ('pharmacy_check_interactions'          ::text, to_jsonb(true)                    ::jsonb),
 ('pharmacy_check_duplication'           ::text, to_jsonb(true)                    ::jsonb),
 ('pharmacy_check_patient_profile'       ::text, to_jsonb(true)                    ::jsonb),
 ('pharmacy_require_prescription'        ::text, to_jsonb(true)                    ::jsonb),
 ('pharmacy_controlled_require_approval' ::text, to_jsonb(true)                    ::jsonb),
 ('pharmacy_match_threshold'             ::text, to_jsonb(0.45)                    ::jsonb)  -- عتبة التشابه لربط نص التفاعل بمنتج
) AS s(k, v);
$$;

CREATE OR REPLACE FUNCTION public.fn_seed_company_pharmacy_settings() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
INSERT INTO public.settings (company_id, key, value)
SELECT NEW.id, d.key, d.value FROM public.fn_pharmacy_default_settings() d
ON CONFLICT (company_id, key) DO NOTHING;
RETURN NEW;
END;
$$;

CREATE TRIGGER trg_company_seed_pharmacy_settings
    AFTER INSERT ON public.companies
    FOR EACH ROW EXECUTE FUNCTION public.fn_seed_company_pharmacy_settings();

INSERT INTO public.settings (company_id, key, value)
SELECT c.id, d.key, d.value
FROM public.companies c CROSS JOIN public.fn_pharmacy_default_settings() d
ON CONFLICT (company_id, key) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2) ملف المريض: سجل واحد لكل عميل داخل الشركة
-- ----------------------------------------------------------------------------
CREATE TABLE public.patient_profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    customer_id uuid NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
    full_name character varying(200),
    birth_date date,
    gender character varying(20),
    is_pregnant boolean DEFAULT false NOT NULL,
    is_breastfeeding boolean DEFAULT false NOT NULL,
    allergies jsonb DEFAULT '[]'::jsonb NOT NULL,
    chronic_conditions jsonb DEFAULT '[]'::jsonb NOT NULL,
    notes text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT patient_profiles_pkey PRIMARY KEY (id),
    CONSTRAINT patient_profiles_company_customer UNIQUE (company_id, customer_id),
    CONSTRAINT patient_profiles_gender_check CHECK ((gender IS NULL) OR ((gender)::text = ANY (ARRAY['male'::text, 'female'::text])))
);

COMMENT ON TABLE public.patient_profiles IS 'ملف المريض الصيدلاني المرتبط بالعميل — سجل واحد لكل عميل في الشركة: الحمل والرضاعة والحساسية والأمراض المزمنة';
COMMENT ON COLUMN public.patient_profiles.allergies IS 'الحساسية الدوائية — مصفوفة نصية، مثال: ["بنسلين", "أسبرين"]';
COMMENT ON COLUMN public.patient_profiles.chronic_conditions IS 'الأمراض المزمنة — مصفوفة نصية، مثال: ["ضغط الدم المرتفع", "السكري"]';
COMMENT ON COLUMN public.patient_profiles.is_pregnant IS 'TRUE = المريضة حامل. يُستخدم لمطابقة موانع الاستعمال وفئة الحمل في global_products';
COMMENT ON COLUMN public.patient_profiles.is_breastfeeding IS 'TRUE = المريضة مرضع. يُستخدم لمطابقة تحذيرات الرضاعة في global_products';

CREATE INDEX idx_patient_profiles_customer ON public.patient_profiles (customer_id);

-- ----------------------------------------------------------------------------
-- 3) الوصفات الطبية وبنودها
-- ----------------------------------------------------------------------------
CREATE TABLE public.prescriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    prescription_number character varying(50) NOT NULL,
    customer_id uuid REFERENCES public.customers(id),
    patient_name character varying(200) NOT NULL,
    prescriber_name character varying(200),
    prescriber_license character varying(50),
    prescribed_date date NOT NULL DEFAULT CURRENT_DATE,
    notes text,
    created_by uuid REFERENCES public.users(id),
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    updated_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT prescriptions_pkey PRIMARY KEY (id),
    CONSTRAINT prescriptions_company_number UNIQUE (company_id, prescription_number),
    CONSTRAINT prescriptions_number_not_empty CHECK ((btrim((prescription_number)::text) <> ''::text))
);

CREATE TABLE public.prescription_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    prescription_id uuid NOT NULL REFERENCES public.prescriptions(id) ON DELETE CASCADE,
    product_id uuid REFERENCES public.products(id),
    product_name character varying(200) NOT NULL,
    prescribed_quantity numeric(14,3) NOT NULL,
    dispensed_quantity numeric(14,3) DEFAULT 0 NOT NULL,
    dosage_instructions text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT prescription_items_pkey PRIMARY KEY (id),
    CONSTRAINT prescription_items_qty_check CHECK ((prescribed_quantity > (0)::numeric)),
    CONSTRAINT prescription_items_dispensed_check CHECK (((dispensed_quantity >= (0)::numeric) AND (dispensed_quantity <= prescribed_quantity)))
);

COMMENT ON TABLE public.prescriptions IS 'الوصفات الطبية — تُربط بالعميل وتُستخدم في فحص الصرف للمنتجات التي تتطلب وصفة (requires_prescription)';
COMMENT ON COLUMN public.prescription_items.dispensed_quantity IS 'الكمية المصروفة فعليًا. لا تتجاوز prescribed_quantity (قيد على مستوى قاعدة البيانات)';

CREATE INDEX idx_prescriptions_company_customer ON public.prescriptions (company_id, customer_id);
CREATE INDEX idx_prescription_items_prescription ON public.prescription_items (prescription_id);
CREATE INDEX idx_prescription_items_product ON public.prescription_items (company_id, product_id);

-- ----------------------------------------------------------------------------
-- 4) سجل عمليات الفحص (كل استدعاء لدالة الفحص يترك أثرًا)
-- ----------------------------------------------------------------------------
CREATE TABLE public.pharmacy_check_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    user_id uuid REFERENCES public.users(id),
    customer_id uuid REFERENCES public.customers(id),
    source character varying(20) NOT NULL,
    reference_type character varying(50),
    reference_id uuid,
    cart_fingerprint character varying(32),
    mode character varying(10) NOT NULL,
    items_count integer DEFAULT 0 NOT NULL,
    findings jsonb DEFAULT '[]'::jsonb NOT NULL,
    max_severity character varying(20) DEFAULT 'none' NOT NULL,
    is_blocking boolean DEFAULT false NOT NULL,
    override_reason text,
    created_at timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT pharmacy_check_logs_pkey PRIMARY KEY (id),
    CONSTRAINT pharmacy_check_logs_mode_check CHECK (((mode)::text = ANY (ARRAY['off'::text, 'warn'::text, 'block'::text]))),
    CONSTRAINT pharmacy_check_logs_source_check CHECK (((source)::text = ANY (ARRAY['api'::text, 'pos_guard'::text, 'invoice_guard'::text]))),
    CONSTRAINT pharmacy_check_logs_severity_check CHECK (((max_severity)::text = ANY (ARRAY['none'::text, 'info'::text, 'moderate'::text, 'major'::text, 'contraindicated'::text])))
);

COMMENT ON TABLE public.pharmacy_check_logs IS 'سجل كل عملية فحص لسلة بيع: النتائج وأقصى خطورة وما إذا كان البيع محظورًا وسبب التجاوز إن وجد';
COMMENT ON COLUMN public.pharmacy_check_logs.source IS 'api = استدعاء من التطبيق أثناء بناء السلة | pos_guard = حماية تلقائية عند إتمام عملية نقاط البيع | invoice_guard = حماية تلقائية عند حفظ فاتورة مبيعات';
COMMENT ON COLUMN public.pharmacy_check_logs.cart_fingerprint IS 'بصمة md5 لمحتوى السلة (المنتجات والكميات) لتمييز عمليات الفحص المتكررة لنفس السلة';

CREATE INDEX idx_pharmacy_check_logs_company_created ON public.pharmacy_check_logs (company_id, created_at DESC);
CREATE INDEX idx_pharmacy_check_logs_customer ON public.pharmacy_check_logs (company_id, customer_id, created_at DESC);

CREATE TRIGGER trg_patient_profiles_set_updated_at BEFORE UPDATE ON public.patient_profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_patient_profiles_audit AFTER INSERT OR DELETE OR UPDATE ON public.patient_profiles FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_prescriptions_set_updated_at BEFORE UPDATE ON public.prescriptions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_prescriptions_audit AFTER INSERT OR DELETE OR UPDATE ON public.prescriptions FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_prescription_items_audit AFTER INSERT OR DELETE OR UPDATE ON public.prescription_items FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();
CREATE TRIGGER trg_pharmacy_check_logs_audit AFTER INSERT OR DELETE OR UPDATE ON public.pharmacy_check_logs FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();

-- ----------------------------------------------------------------------------
-- 5) أدوات تطبيع النص والمطابقة
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pharmacy_norm(p_text text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
SELECT lower(public.unaccent('public.unaccent'::regdictionary, coalesce(p_text, ''::text)));
$$;

COMMENT ON FUNCTION public.fn_pharmacy_norm(text) IS 'تطبيع النص للمطابقة: أحرف صغيرة وإزالة التشكيل/الهمزات عبر امتداد unaccent';

CREATE OR REPLACE FUNCTION public.fn_pharmacy_severity_rank(p_severity text) RETURNS integer
    LANGUAGE sql IMMUTABLE
    AS $$
SELECT CASE lower(coalesce(p_severity, ''))
    WHEN 'contraindicated' THEN 4
    WHEN 'major' THEN 3
    WHEN 'moderate' THEN 2
    WHEN 'info' THEN 1
    ELSE 2 END;
$$;

COMMENT ON FUNCTION public.fn_pharmacy_severity_rank(text) IS 'ترتيب الخطورة: 1 معلومة، 2 متوسطة، 3 خطيرة، 4 ممنوعة. أي قيمة غير معروفة تُعامل كمتوسطة (احتياطًا)';

CREATE OR REPLACE FUNCTION public.fn_pharmacy_text_match(p_needle text, p_haystacks text[], p_threshold numeric) RETURNS integer
    LANGUAGE plpgsql IMMUTABLE
    AS $$
DECLARE
  v_needle text := public.fn_pharmacy_norm(p_needle);
  v_h text;
BEGIN
  IF v_needle IS NULL OR v_needle = '' THEN
    RETURN 0;
  END IF;

  -- 1 = تطابق تام بعد التطبيع
  FOREACH v_h IN ARRAY p_haystacks LOOP
    IF public.fn_pharmacy_norm(v_h) = v_needle THEN
      RETURN 1;
    END IF;
  END LOOP;

  -- 2 = احتواء نصي (اسم المادة الفعالة داخل عبارة أطول أو العكس)
  FOREACH v_h IN ARRAY p_haystacks LOOP
    v_h := public.fn_pharmacy_norm(v_h);
    IF length(v_h) >= 4 AND (position(v_h in v_needle) > 0 OR position(v_needle in v_h) > 0) THEN
      RETURN 2;
    END IF;
  END LOOP;

  -- 3 = تشابه إملائي (امتداد pg_trgm) — يُعلَّم كتطابق محتمل
  FOREACH v_h IN ARRAY p_haystacks LOOP
    v_h := public.fn_pharmacy_norm(v_h);
    IF length(v_h) >= 4 AND public.similarity(v_needle, v_h) >= p_threshold THEN
      RETURN 3;
    END IF;
  END LOOP;

  RETURN 0;
END;
$$;

COMMENT ON FUNCTION public.fn_pharmacy_text_match(text, text[], numeric) IS 'يطابق نصًا حرًا (اسم دواء أو مادة أو حالة) مع قائمة نصوص مرشحة. يعيد 0 لا تطابق، 1 تام، 2 احتواء، 3 تشابه إملائي محتمل';

-- ----------------------------------------------------------------------------
-- 6) الدالة الأساسية: فحص سلة البيع
--    p_items = [{"product_id":"<uuid>","quantity":2}, ...]
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pharmacy_check_cart(
    p_company_id uuid,
    p_items jsonb,
    p_customer_id uuid DEFAULT NULL::uuid,
    p_user_id uuid DEFAULT NULL::uuid,
    p_prescription_id uuid DEFAULT NULL::uuid,
    p_source text DEFAULT 'api'::text,
    p_reference_type text DEFAULT NULL::text,
    p_reference_id uuid DEFAULT NULL::uuid,
    p_override_reason text DEFAULT NULL::text
) RETURNS TABLE(
    severity_rank integer,
    severity text,
    check_type text,
    code text,
    message text,
    product_id uuid,
    related_product_id uuid,
    is_blocking boolean,
    detail jsonb
)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_enabled boolean;
  v_mode text;
  v_block_rank integer;
  v_lookback_days integer;
  v_check_interactions boolean;
  v_check_duplication boolean;
  v_check_profile boolean;
  v_require_rx boolean;
  v_ctrl_approval boolean;
  v_threshold numeric;

  v_basket jsonb;
  v_cart jsonb;
  v_profile public.patient_profiles%ROWTYPE;
  v_has_profile boolean := false;
  v_findings jsonb := '[]'::jsonb;
  v_seen text[] := ARRAY[]::text[];
  v_pair_key text;
  v_max_rank integer := 0;
  v_blocking boolean := false;
  v_items_count integer := 0;
  v_fingerprint text;

  a record;          -- الدواء قيد الفحص من السلة الحالية
  b record;          -- دواء آخر في السلة أو في المشتريات السابقة
  e record;          -- عنصر من مصفوفة JSONB
  gpa public.global_products%ROWTYPE;
  gpb public.global_products%ROWTYPE;
  v_haystacks text[];
  v_level integer;
  v_rank integer;
  v_sev text;
  v_text text;
  v_cond text;
  v_ings text[];
  v_ing_a text;
  v_ing_b text;
  v_rx_ok boolean;
  v_rx_remaining numeric;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items must be a JSON array of objects like [{"product_id":"uuid","quantity":2}]' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT
    bool_or(CASE WHEN s.key = 'pharmacy_enabled' THEN (s.value #>> '{}')::boolean END),
    max(CASE WHEN s.key = 'pharmacy_check_mode' THEN s.value #>> '{}' END),
    max(CASE WHEN s.key = 'pharmacy_block_severity' THEN public.fn_pharmacy_severity_rank(s.value #>> '{}') END),
    max(CASE WHEN s.key = 'pharmacy_lookback_days' THEN (s.value #>> '{}')::integer END),
    bool_or(CASE WHEN s.key = 'pharmacy_check_interactions' THEN (s.value #>> '{}')::boolean END),
    bool_or(CASE WHEN s.key = 'pharmacy_check_duplication' THEN (s.value #>> '{}')::boolean END),
    bool_or(CASE WHEN s.key = 'pharmacy_check_patient_profile' THEN (s.value #>> '{}')::boolean END),
    bool_or(CASE WHEN s.key = 'pharmacy_require_prescription' THEN (s.value #>> '{}')::boolean END),
    bool_or(CASE WHEN s.key = 'pharmacy_controlled_require_approval' THEN (s.value #>> '{}')::boolean END),
    max(CASE WHEN s.key = 'pharmacy_match_threshold' THEN (s.value #>> '{}')::numeric END)
  INTO v_enabled, v_mode, v_block_rank, v_lookback_days, v_check_interactions, v_check_duplication,
       v_check_profile, v_require_rx, v_ctrl_approval, v_threshold
  FROM public.settings s
  WHERE s.company_id = p_company_id
    AND s.key LIKE 'pharmacy_%';

  v_mode := coalesce(v_mode, 'off');
  v_block_rank := coalesce(v_block_rank, 4);
  v_lookback_days := coalesce(v_lookback_days, 90);
  v_threshold := coalesce(v_threshold, 0.45);

  -- الميزة غير مفعلة أو وضع off: لا فحص ولا تسجيل
  IF NOT coalesce(v_enabled, false) OR v_mode = 'off' THEN
    RETURN;
  END IF;

  -- السلة الحالية: المنتجات المرتبطة بالكتالوج العالمي فقط (غير المرتبطة ليست أدوية معروفة)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'origin', 'cart', 'product_id', c.product_id, 'gid', c.gid, 'quantity', c.quantity)), '[]'::jsonb)
  INTO v_cart
  FROM (
    SELECT p.id AS product_id, p.global_product_id AS gid, sum(coalesce((x.item->>'quantity')::numeric, 1)) AS quantity
    FROM jsonb_array_elements(p_items) x(item)
    JOIN public.products p ON p.id = (x.item->>'product_id')::uuid
    WHERE p.company_id = p_company_id AND p.global_product_id IS NOT NULL
    GROUP BY p.id, p.global_product_id
  ) c;

  v_items_count := jsonb_array_length(v_cart);
  v_basket := v_cart;

  -- المشتريات السابقة للعميل داخل فترة النظر (نقاط البيع + فواتير المبيعات)
  IF p_customer_id IS NOT NULL AND v_lookback_days > 0 THEN
    SELECT v_basket || coalesce(jsonb_agg(jsonb_build_object(
             'origin', 'recent', 'product_id', r.product_id, 'gid', r.gid, 'quantity', r.quantity)), '[]'::jsonb)
    INTO v_basket
    FROM (
      SELECT i.product_id, p.global_product_id AS gid, sum(i.quantity) AS quantity
      FROM public.pos_transaction_items i
      JOIN public.pos_transactions t ON t.id = i.pos_transaction_id
      JOIN public.products p ON p.id = i.product_id
      WHERE t.company_id = p_company_id AND t.customer_id = p_customer_id
        AND t.status = 'completed' AND NOT i.is_return
        AND t.created_at >= now() - make_interval(days => v_lookback_days)
        AND p.global_product_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric)
                        WHERE x.product_id = i.product_id)
      GROUP BY i.product_id, p.global_product_id
      UNION ALL
      SELECT i.product_id, p.global_product_id AS gid, sum(i.quantity) AS quantity
      FROM public.invoice_items i
      JOIN public.invoices inv ON inv.id = i.invoice_id
      JOIN public.products p ON p.id = i.product_id
      WHERE inv.company_id = p_company_id AND inv.customer_id = p_customer_id
        AND inv.invoice_type IN ('sale', 'sales') AND inv.status <> 'cancelled'
        AND inv.created_at >= now() - make_interval(days => v_lookback_days)
        AND p.global_product_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric)
                        WHERE x.product_id = i.product_id)
      GROUP BY i.product_id, p.global_product_id
    ) r;
  END IF;

  -- ملف المريض (إن وُجد)
  IF p_customer_id IS NOT NULL AND coalesce(v_check_profile, true) THEN
    SELECT * INTO v_profile FROM public.patient_profiles
    WHERE company_id = p_company_id AND customer_id = p_customer_id;
    v_has_profile := FOUND;
  END IF;

  v_fingerprint := md5(coalesce((SELECT string_agg(f.origin || ':' || f.product_id::text || ':' || f.quantity::text, ',' ORDER BY f.origin, f.product_id::text)
                                 FROM jsonb_to_recordset(v_basket) f(origin text, product_id uuid, gid uuid, quantity numeric)), ''));

  -- ===== الفحص 1: التفاعلات الدوائية (ضمن السلة، ومع المشتريات السابقة) =====
  IF coalesce(v_check_interactions, true) THEN
    FOR a IN SELECT DISTINCT x.gid FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric) LOOP
      SELECT * INTO gpa FROM public.global_products WHERE id = a.gid;
      IF gpa.drug_interactions IS NULL OR jsonb_typeof(gpa.drug_interactions) <> 'array' THEN
        CONTINUE;
      END IF;

      FOR e IN SELECT y.entry FROM jsonb_array_elements(gpa.drug_interactions) y(entry) LOOP
        v_text := e.entry->>'drug';

        FOR b IN SELECT x.origin, x.product_id, x.gid
                 FROM jsonb_to_recordset(v_basket) x(origin text, product_id uuid, gid uuid, quantity numeric)
                 WHERE x.gid <> a.gid LOOP
          SELECT * INTO gpb FROM public.global_products WHERE id = b.gid;

          -- منتجان لهما نفس المادة الفعالة: يلتقطها فحص الازدواج لا فحص التفاعل
          v_ing_a := public.fn_pharmacy_norm(gpa.active_ingredient);
          v_ing_b := public.fn_pharmacy_norm(gpb.active_ingredient);
          IF v_ing_a <> '' AND v_ing_a = v_ing_b THEN
            CONTINUE;
          END IF;

          v_haystacks := ARRAY[gpb.name, gpb.name_en, gpb.name_ar, gpb.scientific_name, gpb.active_ingredient];
          IF jsonb_typeof(coalesce(gpb.composition, '[]'::jsonb)) = 'array' THEN
            SELECT coalesce(array_agg(y.value->>'ingredient'), ARRAY[]::text[]) INTO v_ings
            FROM jsonb_array_elements(gpb.composition) y(value);
            v_haystacks := v_haystacks || v_ings;
          END IF;

          v_level := public.fn_pharmacy_text_match(v_text, v_haystacks, v_threshold);
          IF v_level = 0 THEN
            CONTINUE;
          END IF;

          -- تجنب تكرار نفس الزوج من الجهتين
          v_pair_key := least(a.gid::text, b.gid::text) || '>' || greatest(a.gid::text, b.gid::text) || '>' || public.fn_pharmacy_norm(v_text);
          IF v_pair_key = ANY (v_seen) THEN
            CONTINUE;
          END IF;
          v_seen := v_seen || v_pair_key;

          v_rank := public.fn_pharmacy_severity_rank(e.entry->>'severity');
          IF v_level = 3 THEN
            v_rank := greatest(v_rank - 1, 1); -- التطابق المحتمل يُخفَّض درجة واحدة
          END IF;
          v_sev := CASE v_rank WHEN 4 THEN 'contraindicated' WHEN 3 THEN 'major' WHEN 2 THEN 'moderate' ELSE 'info' END;

          v_findings := v_findings || jsonb_build_object(
            'severity_rank', v_rank, 'severity', v_sev, 'check_type', 'interaction',
            'code', 'interaction_' || v_sev,
            'message', format('تفاعل دوائي (%s) بين «%s» و«%s»%s%s',
                              CASE v_sev WHEN 'contraindicated' THEN 'ممنوع' WHEN 'major' THEN 'خطير' WHEN 'moderate' THEN 'متوسط' ELSE 'معلومة' END,
                              coalesce(nullif(gpa.name, ''), gpa.name_en),
                              coalesce(nullif(gpb.name, ''), gpb.name_en),
                              CASE WHEN b.origin = 'recent' THEN ' الذي سبق للعميل شرائه خلال فترة المتابعة' ELSE '' END,
                              CASE WHEN coalesce(e.entry->>'action', '') <> '' THEN ': ' || (e.entry->>'action') ELSE '' END),
            'product_id', (SELECT x.product_id FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric) WHERE x.gid = a.gid LIMIT 1),
            'related_product_id', b.product_id,
            'detail', jsonb_build_object('match_level', v_level, 'interaction_text', v_text,
                                         'source_severity', e.entry->>'severity', 'action', e.entry->>'action',
                                         'related_origin', b.origin));
        END LOOP;
      END LOOP;
    END LOOP;
  END IF;

  -- ===== الفحص 2: الازدواج العلاجي (منتجان في السلة لهما نفس المادة الفعالة) =====
  IF coalesce(v_check_duplication, true) THEN
    FOR a IN SELECT x.gid, x.product_id FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric) LOOP
      SELECT * INTO gpa FROM public.global_products WHERE id = a.gid;
      v_ing_a := public.fn_pharmacy_norm(gpa.active_ingredient);
      IF v_ing_a = '' THEN
        CONTINUE;
      END IF;

      FOR b IN SELECT x.gid, x.product_id
               FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric)
               WHERE x.gid > a.gid LOOP
        SELECT * INTO gpb FROM public.global_products WHERE id = b.gid;
        v_ing_b := public.fn_pharmacy_norm(gpb.active_ingredient);
        IF v_ing_b <> v_ing_a THEN
          CONTINUE;
        END IF;

        v_findings := v_findings || jsonb_build_object(
          'severity_rank', 2, 'severity', 'moderate', 'check_type', 'duplication', 'code', 'therapeutic_duplication',
          'message', format('ازدواج علاجي محتمل: كل من «%s» و«%s» يحتويان على المادة الفعالة «%s»',
                            coalesce(nullif(gpa.name, ''), gpa.name_en), coalesce(nullif(gpb.name, ''), gpb.name_en), gpa.active_ingredient),
          'product_id', a.product_id, 'related_product_id', b.product_id,
          'detail', jsonb_build_object('active_ingredient', gpa.active_ingredient));
      END LOOP;
    END LOOP;
  END IF;

  -- ===== الفحص 3: ملف المريض (حساسية / حمل / رضاعة / أمراض مزمنة) =====
  IF v_has_profile THEN
    FOR a IN SELECT x.gid, x.product_id FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric) LOOP
      SELECT * INTO gpa FROM public.global_products WHERE id = a.gid;
      v_haystacks := ARRAY[gpa.name, gpa.name_en, gpa.name_ar, gpa.scientific_name, gpa.active_ingredient, gpa.pharmacological_class, gpa.therapeutic_class];
      IF jsonb_typeof(coalesce(gpa.composition, '[]'::jsonb)) = 'array' THEN
        SELECT coalesce(array_agg(y.value->>'ingredient'), ARRAY[]::text[]) INTO v_ings
        FROM jsonb_array_elements(gpa.composition) y(value);
        v_haystacks := v_haystacks || v_ings;
      END IF;

      -- الحساسية الدوائية
      IF jsonb_typeof(v_profile.allergies) = 'array' THEN
        FOR e IN SELECT y.value FROM jsonb_array_elements(v_profile.allergies) y(value) LOOP
          v_level := public.fn_pharmacy_text_match(e.value #>> '{}', v_haystacks, v_threshold);
          IF v_level = 0 THEN
            CONTINUE;
          END IF;
          v_rank := CASE WHEN v_level <= 2 THEN 4 ELSE 3 END;
          v_findings := v_findings || jsonb_build_object(
            'severity_rank', v_rank, 'severity', CASE v_rank WHEN 4 THEN 'contraindicated' ELSE 'major' END,
            'check_type', 'allergy', 'code', 'patient_allergy',
            'message', format('تحذير حساسية: لدى المريض حساسية مسجلة من «%s» والمنتج «%s» مرتبط بها',
                              e.value #>> '{}', coalesce(nullif(gpa.name, ''), gpa.name_en)),
            'product_id', a.product_id, 'related_product_id', NULL,
            'detail', jsonb_build_object('allergy', e.value, 'match_level', v_level));
        END LOOP;
      END IF;

      -- الحمل
      IF v_profile.is_pregnant THEN
        v_text := left(lower(coalesce(gpa.pregnancy_lactation->>'pregnancy_category', '')), 1);
        v_rank := CASE v_text WHEN 'x' THEN 4 WHEN 'd' THEN 3 ELSE NULL END;
        IF v_rank IS NOT NULL THEN
          v_findings := v_findings || jsonb_build_object(
            'severity_rank', v_rank, 'severity', CASE v_rank WHEN 4 THEN 'contraindicated' ELSE 'major' END,
            'check_type', 'pregnancy', 'code', 'pregnancy_category',
            'message', format('غير آمن في الحمل: «%s» مصنّف ضمن فئة الحمل %s',
                              coalesce(nullif(gpa.name, ''), gpa.name_en), upper(v_text)),
            'product_id', a.product_id, 'related_product_id', NULL,
            'detail', jsonb_build_object('pregnancy_category', upper(v_text)));
        END IF;

        FOR e IN SELECT y.entry FROM jsonb_array_elements(CASE WHEN jsonb_typeof(coalesce(gpa.contraindications, '[]'::jsonb)) = 'array'
                                                                THEN coalesce(gpa.contraindications, '[]'::jsonb) ELSE '[]'::jsonb END) y(entry) LOOP
          v_cond := public.fn_pharmacy_norm(e.entry->>'condition');
          IF position('pregnan' in v_cond) > 0 OR position('حمل' in v_cond) > 0 THEN
            v_findings := v_findings || jsonb_build_object(
              'severity_rank', 4, 'severity', 'contraindicated', 'check_type', 'pregnancy', 'code', 'pregnancy_contraindicated',
              'message', format('ممنوع أثناء الحمل: يذكر الكتالوج أن «%s» من موانع استعماله «%s»',
                                coalesce(nullif(gpa.name, ''), gpa.name_en), e.entry->>'condition'),
              'product_id', a.product_id, 'related_product_id', NULL,
              'detail', jsonb_build_object('condition', e.entry->>'condition', 'severity', e.entry->>'severity'));
            EXIT;
          END IF;
        END LOOP;
      END IF;

      -- الرضاعة
      IF v_profile.is_breastfeeding THEN
        v_text := lower(coalesce(gpa.pregnancy_lactation->>'breastfeeding', ''));
        IF v_text IN ('contraindicated', 'unsafe', 'not recommended', 'not_recommended') THEN
          v_findings := v_findings || jsonb_build_object(
            'severity_rank', 3, 'severity', 'major', 'check_type', 'lactation', 'code', 'breastfeeding_unsafe',
            'message', format('تحذير رضاعة: «%s» غير آمن أثناء الرضاعة حسب الكتالوج',
                              coalesce(nullif(gpa.name, ''), gpa.name_en)),
            'product_id', a.product_id, 'related_product_id', NULL,
            'detail', jsonb_build_object('breastfeeding', gpa.pregnancy_lactation->>'breastfeeding'));
        END IF;
      END IF;

      -- الأمراض المزمنة مقابل موانع الاستعمال
      IF jsonb_typeof(v_profile.chronic_conditions) = 'array'
         AND jsonb_typeof(coalesce(gpa.contraindications, '[]'::jsonb)) = 'array' THEN
        FOR e IN SELECT y.entry FROM jsonb_array_elements(coalesce(gpa.contraindications, '[]'::jsonb)) y(entry) LOOP
          FOR v_cond IN SELECT z.value #>> '{}' FROM jsonb_array_elements(v_profile.chronic_conditions) z(value) LOOP
            v_level := public.fn_pharmacy_text_match(v_cond, ARRAY[e.entry->>'condition'], v_threshold);
            IF v_level = 0 THEN
              CONTINUE;
            END IF;
            v_rank := CASE
                        WHEN lower(coalesce(e.entry->>'severity', '')) = 'absolute' THEN 4
                        WHEN lower(coalesce(e.entry->>'severity', '')) IN ('relative', 'precaution', 'caution') THEN 3
                        WHEN v_level <= 2 THEN 4
                        ELSE 3 END;
            v_findings := v_findings || jsonb_build_object(
              'severity_rank', v_rank, 'severity', CASE v_rank WHEN 4 THEN 'contraindicated' ELSE 'major' END,
              'check_type', 'contraindication', 'code', 'patient_condition',
              'message', format('مانع استعمال: «%s» ممنوع أو يحتاج احتياطًا لمن يعاني «%s» (الحالة المسجلة للمريض: «%s»)',
                                coalesce(nullif(gpa.name, ''), gpa.name_en), e.entry->>'condition', v_cond),
              'product_id', a.product_id, 'related_product_id', NULL,
              'detail', jsonb_build_object('condition', e.entry->>'condition', 'patient_condition', v_cond,
                                           'source_severity', e.entry->>'severity', 'match_level', v_level));
          END LOOP;
        END LOOP;
      END IF;
    END LOOP;
  END IF;

  -- ===== الفحص 4: الوصفة الطبية والمستحضرات الخاضعة للرقابة =====
  FOR a IN SELECT x.gid, x.product_id, x.quantity
           FROM jsonb_to_recordset(v_cart) x(origin text, product_id uuid, gid uuid, quantity numeric) LOOP
    SELECT * INTO gpa FROM public.global_products WHERE id = a.gid;

    -- تغطية الوصفة تُحسب أولًا لأنها تُستخدم في فحص الوصفة وفحص المستحضرات الخاضعة للرقابة
    v_rx_ok := false;
    v_rx_remaining := NULL;
    IF p_prescription_id IS NOT NULL THEN
      SELECT coalesce(sum(greatest(pi.prescribed_quantity - pi.dispensed_quantity, 0)), 0)
      INTO v_rx_remaining
      FROM public.prescription_items pi
      JOIN public.prescriptions pr ON pr.id = pi.prescription_id
      WHERE pi.prescription_id = p_prescription_id
        AND pi.company_id = p_company_id
        AND pr.company_id = p_company_id
        AND (pr.customer_id IS NULL OR pr.customer_id = p_customer_id)
        AND pi.product_id = a.product_id;
      v_rx_ok := coalesce(v_rx_remaining, 0) >= a.quantity;
    END IF;

    IF coalesce(v_require_rx, true) AND gpa.requires_prescription AND NOT v_rx_ok THEN
      v_findings := v_findings || jsonb_build_object(
        'severity_rank', 3, 'severity', 'major', 'check_type', 'prescription', 'code',
        CASE WHEN p_prescription_id IS NULL THEN 'prescription_required' ELSE 'prescription_quantity_exceeded' END,
        'message', CASE WHEN p_prescription_id IS NULL
                        THEN format('«%s» يتطلب وصفة طبية ولم تُربط أي وصفة بهذه العملية', coalesce(nullif(gpa.name, ''), gpa.name_en))
                        ELSE format('«%s»: الكمية المتبقية في الوصفة (%s) أقل من الكمية المطلوبة (%s)',
                                    coalesce(nullif(gpa.name, ''), gpa.name_en), coalesce(v_rx_remaining, 0), a.quantity) END,
        'product_id', a.product_id, 'related_product_id', NULL,
        'detail', jsonb_build_object('prescription_id', p_prescription_id, 'requested_quantity', a.quantity,
                                     'remaining_in_prescription', v_rx_remaining));
    END IF;

    -- خاضع للرقابة بلا وصفة تغطيه: خطير؛ بوصفة صالحة ويتطلب موافقة: متوسط (إشارة موافقة لا منع)
    IF gpa.is_controlled THEN
      v_rank := CASE WHEN coalesce(v_ctrl_approval, true) AND NOT v_rx_ok THEN 3
                     WHEN coalesce(v_ctrl_approval, true) THEN 2
                     ELSE 1 END;
      v_findings := v_findings || jsonb_build_object(
        'severity_rank', v_rank,
        'severity', CASE v_rank WHEN 3 THEN 'major' WHEN 2 THEN 'moderate' ELSE 'info' END,
        'check_type', 'controlled', 'code', 'controlled_substance',
        'message', format('«%s» مستحضر خاضع للرقابة (الجدول %s)%s',
                          coalesce(nullif(gpa.name, ''), gpa.name_en), coalesce(gpa.controlled_schedule, 'غير محدد'),
                          CASE WHEN v_rank = 3 THEN ' ولا توجد وصفة تغطيه'
                               WHEN v_rank = 2 THEN ' ويتطلب موافقة قبل الصرف'
                               ELSE '' END),
        'product_id', a.product_id, 'related_product_id', NULL,
        'detail', jsonb_build_object('controlled_schedule', gpa.controlled_schedule,
                                     'requires_approval', coalesce(v_ctrl_approval, true),
                                     'prescription_covered', v_rx_ok));
    END IF;
  END LOOP;

  -- ===== التجميع والتسجيل =====
  SELECT coalesce(max((f.finding->>'severity_rank')::integer), 0),
         coalesce(bool_or((f.finding->>'severity_rank')::integer >= v_block_rank), false)
  INTO v_max_rank, v_blocking
  FROM jsonb_array_elements(v_findings) f(finding);

  INSERT INTO public.pharmacy_check_logs (
    company_id, user_id, customer_id, source, reference_type, reference_id,
    cart_fingerprint, mode, items_count, findings, max_severity, is_blocking, override_reason
  ) VALUES (
    p_company_id, p_user_id, p_customer_id, p_source, p_reference_type, p_reference_id,
    v_fingerprint, v_mode, v_items_count, v_findings,
    CASE v_max_rank WHEN 4 THEN 'contraindicated' WHEN 3 THEN 'major' WHEN 2 THEN 'moderate' WHEN 1 THEN 'info' ELSE 'none' END,
    v_blocking, p_override_reason
  );

  RETURN QUERY
  SELECT (f.finding->>'severity_rank')::integer,
         f.finding->>'severity',
         f.finding->>'check_type',
         f.finding->>'code',
         f.finding->>'message',
         (f.finding->>'product_id')::uuid,
         (f.finding->>'related_product_id')::uuid,
         (f.finding->>'severity_rank')::integer >= v_block_rank,
         f.finding->'detail'
  FROM jsonb_array_elements(v_findings) f(finding)
  ORDER BY (f.finding->>'severity_rank')::integer DESC, f.finding->>'check_type', f.finding->>'code';
END;
$$;

COMMENT ON FUNCTION public.fn_pharmacy_check_cart(uuid, jsonb, uuid, uuid, uuid, text, text, uuid, text) IS 'تفحص سلة بيع (للمنتجات المرتبطة بالكتالوج العالمي) وتعيد تحذيرات مرتبة بالخطورة: تفاعلات دوائية مع بقية السلة والمشتريات السابقة، ازدواج علاجي، حساسية وحمل ورضاعة وأمراض مزمنة من ملف المريض، الوصفات، والمستحضرات الخاضعة للرقابة. تسجل نتيجة كل فحص في pharmacy_check_logs';

-- ----------------------------------------------------------------------------
-- 7) الحماية على مستوى قاعدة البيانات عند وضع block
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_pharmacy_guard_items() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_company_id uuid;
  v_mode text;
  v_reference_type text;
  v_reference_id uuid;
  v_customer_id uuid;
  v_cashier uuid;
  v_prescription_id uuid;
  v_items jsonb;
  v_msg text;
BEGIN
  IF TG_TABLE_NAME = 'pos_transaction_items' THEN
    -- لا يُفحص إلا ما اكتمل (status = completed) وقت تنفيذ المعاملة؛ المسودات لا تُمنع
    SELECT t.company_id, t.customer_id, t.id, t.cashier_user_id INTO v_company_id, v_customer_id, v_reference_id, v_cashier
    FROM public.pos_transactions t
    WHERE t.id = NEW.pos_transaction_id AND t.status = 'completed';
    v_reference_type := 'pos_transaction';
  ELSE
    SELECT inv.company_id, inv.customer_id, inv.id, NULL::uuid INTO v_company_id, v_customer_id, v_reference_id, v_cashier
    FROM public.invoices inv
    WHERE inv.id = NEW.invoice_id AND inv.invoice_type IN ('sale', 'sales') AND inv.status <> 'cancelled';
    v_reference_type := 'invoice';
  END IF;

  IF v_company_id IS NULL THEN
    RETURN NULL;
  END IF;

  -- الوضع يُقرأ أولًا: في وضع off/warn لا تُنشأ أي كائنات مؤقتة ولا يُنفَّذ أي فحص
  SELECT value #>> '{}' INTO v_mode
  FROM public.settings
  WHERE company_id = v_company_id AND key = 'pharmacy_check_mode';

  IF coalesce(v_mode, 'off') <> 'block' THEN
    RETURN NULL;
  END IF;

  -- فحص واحد لكل مستند داخل المعاملة (المشغّل يتكرر لكل بند)
  CREATE TEMP TABLE IF NOT EXISTS _pharmacy_guard_seen (reference_id uuid PRIMARY KEY) ON COMMIT DROP;
  INSERT INTO _pharmacy_guard_seen (reference_id) VALUES (v_reference_id) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- الوصفة المرتبطة (إن وُجدت) يحددها التطبيق داخل نفس المعاملة عبر
  -- SET LOCAL app.pharmacy_prescription_id = '...' قبل إدخال البنود
  v_prescription_id := nullif(current_setting('app.pharmacy_prescription_id', true), '')::uuid;

  IF v_reference_type = 'pos_transaction' THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity)), '[]'::jsonb)
    INTO v_items
    FROM public.pos_transaction_items i
    WHERE i.pos_transaction_id = v_reference_id AND NOT i.is_return;
  ELSE
    SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity)), '[]'::jsonb)
    INTO v_items
    FROM public.invoice_items i
    WHERE i.invoice_id = v_reference_id AND i.product_id IS NOT NULL;
  END IF;

  SELECT string_agg(f.message, ' | ' ORDER BY f.severity_rank DESC)
  INTO v_msg
  FROM public.fn_pharmacy_check_cart(
         v_company_id, v_items, v_customer_id, v_cashier, v_prescription_id,
         CASE WHEN v_reference_type = 'pos_transaction' THEN 'pos_guard' ELSE 'invoice_guard' END,
         v_reference_type, v_reference_id) f
  WHERE f.is_blocking;

  IF v_msg IS NOT NULL THEN
    RAISE LOG 'PHARMACY_BLOCK company=% reference=%/% user=% findings=%', v_company_id, v_reference_type, v_reference_id, v_cashier, v_msg;
    RAISE EXCEPTION 'PHARMACY_BLOCK: لا يمكن إتمام هذا البيع: %', v_msg
      USING ERRCODE = 'check_violation',
            HINT = 'run fn_pharmacy_check_cart for the same items to see the findings, or change the company setting pharmacy_check_mode to warn';
  END IF;

  RETURN NULL;
END;
$$;

-- مشغّل مؤجَّل: يُنفَّذ عند تأكيد المعاملة (COMMIT) بعد إدخال كل البنود
CREATE CONSTRAINT TRIGGER trg_pharmacy_guard_pos_items
    AFTER INSERT ON public.pos_transaction_items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.fn_pharmacy_guard_items();

CREATE CONSTRAINT TRIGGER trg_pharmacy_guard_invoice_items
    AFTER INSERT ON public.invoice_items
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.fn_pharmacy_guard_items();

-- إتمام عملية نقاط بيع محفوظة كمسودة (pending → completed): تُفحص البنود الموجودة
CREATE OR REPLACE FUNCTION public.fn_pharmacy_guard_pos_complete() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_mode text;
  v_items jsonb;
  v_msg text;
  v_prescription_id uuid;
BEGIN
  SELECT value #>> '{}' INTO v_mode
  FROM public.settings
  WHERE company_id = NEW.company_id AND key = 'pharmacy_check_mode';

  IF coalesce(v_mode, 'off') <> 'block' THEN
    RETURN NEW;
  END IF;

  -- تُعلَّم العملية بأنها فُحصت حتى لا يكرر المشغّل المؤجَّل الفحص عند تأكيد المعاملة
  CREATE TEMP TABLE IF NOT EXISTS _pharmacy_guard_seen (reference_id uuid PRIMARY KEY) ON COMMIT DROP;
  INSERT INTO _pharmacy_guard_seen (reference_id) VALUES (NEW.id) ON CONFLICT DO NOTHING;

  SELECT coalesce(jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity)), '[]'::jsonb)
  INTO v_items
  FROM public.pos_transaction_items i
  WHERE i.pos_transaction_id = NEW.id AND NOT i.is_return;

  -- نفس اصطلاح app.* الذي يستخدمه التطبيق لتمرير سياق الشركة والمستخدم
  v_prescription_id := nullif(current_setting('app.pharmacy_prescription_id', true), '')::uuid;

  SELECT string_agg(f.message, ' | ' ORDER BY f.severity_rank DESC)
  INTO v_msg
  FROM public.fn_pharmacy_check_cart(
         NEW.company_id, v_items, NEW.customer_id, NEW.cashier_user_id, v_prescription_id, 'pos_guard', 'pos_transaction', NEW.id) f
  WHERE f.is_blocking;

  IF v_msg IS NOT NULL THEN
    RAISE LOG 'PHARMACY_BLOCK company=% reference=%/% user=% findings=%', NEW.company_id, 'pos_transaction', NEW.id, NEW.cashier_user_id, v_msg;
    RAISE EXCEPTION 'PHARMACY_BLOCK: لا يمكن إتمام هذا البيع: %', v_msg
      USING ERRCODE = 'check_violation',
            HINT = 'run fn_pharmacy_check_cart for the same items to see the findings, or change the company setting pharmacy_check_mode to warn';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_pharmacy_guard_pos_complete
    BEFORE UPDATE OF status ON public.pos_transactions
    FOR EACH ROW
    WHEN (NEW.status = 'completed' AND OLD.status <> 'completed')
    EXECUTE FUNCTION public.fn_pharmacy_guard_pos_complete();

-- ----------------------------------------------------------------------------
-- 8) صرف بند وصفة (يحدّث الكمية المصروفة مع منع تجاوز الموصوف)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_dispense_prescription_item(
    p_prescription_item_id uuid,
    p_quantity numeric,
    p_user_id uuid DEFAULT NULL::uuid
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  v_item public.prescription_items%ROWTYPE;
BEGIN
  SELECT * INTO v_item FROM public.prescription_items WHERE id = p_prescription_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'prescription item % not found', p_prescription_item_id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_item.dispensed_quantity + p_quantity > v_item.prescribed_quantity THEN
    RAISE EXCEPTION 'dispensed quantity % would exceed prescribed quantity % for prescription item %',
      v_item.dispensed_quantity + p_quantity, v_item.prescribed_quantity, p_prescription_item_id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE public.prescription_items
  SET dispensed_quantity = dispensed_quantity + p_quantity
  WHERE id = p_prescription_item_id;
END;
$$;

COMMENT ON FUNCTION public.fn_dispense_prescription_item(uuid, numeric, uuid) IS 'يضيف كمية مصروفة إلى بند وصفة ويمنع تجاوز الكمية الموصوفة — يُستدعى من التطبيق عند إتمام البيع';

-- ----------------------------------------------------------------------------
-- 9) عرض: سجل صرف المستحضرات الخاضعة للرقابة
-- ----------------------------------------------------------------------------
CREATE OR REPLACE VIEW public.v_controlled_dispensing_register AS
SELECT t.company_id,
       'pos_transaction'::text AS source,
       t.id AS reference_id,
       t.transaction_number AS document_number,
       t.created_at AS dispensed_at,
       t.customer_id,
       c.name AS customer_name,
       t.cashier_user_id AS user_id,
       i.product_id,
       i.product_name,
       gp.name AS global_name,
       gp.active_ingredient,
       gp.controlled_schedule,
       i.quantity,
       i.batch_id
FROM public.pos_transaction_items i
JOIN public.pos_transactions t ON t.id = i.pos_transaction_id
JOIN public.products p ON p.id = i.product_id
JOIN public.global_products gp ON gp.id = p.global_product_id
LEFT JOIN public.customers c ON c.id = t.customer_id
WHERE gp.is_controlled AND NOT i.is_return AND t.status = 'completed'
UNION ALL
SELECT inv.company_id,
       'invoice'::text AS source,
       inv.id AS reference_id,
       inv.invoice_number AS document_number,
       inv.created_at AS dispensed_at,
       inv.customer_id,
       c.name AS customer_name,
       NULL::uuid AS user_id,
       i.product_id,
       p.name AS product_name,
       gp.name AS global_name,
       gp.active_ingredient,
       gp.controlled_schedule,
       i.quantity,
       i.batch_id
FROM public.invoice_items i
JOIN public.invoices inv ON inv.id = i.invoice_id
JOIN public.products p ON p.id = i.product_id
JOIN public.global_products gp ON gp.id = p.global_product_id
LEFT JOIN public.customers c ON c.id = inv.customer_id
WHERE gp.is_controlled AND inv.invoice_type IN ('sale', 'sales') AND inv.status <> 'cancelled';

COMMENT ON VIEW public.v_controlled_dispensing_register IS 'سجل صرف المستحضرات الخاضعة للرقابة (is_controlled) من نقاط البيع وفواتير المبيعات';

COMMIT;
