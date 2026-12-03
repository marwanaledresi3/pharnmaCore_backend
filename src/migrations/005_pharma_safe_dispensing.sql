-- Incremental safe-dispensing data for the existing pharma safety module.
-- Reuses pharma_safety_checks and pharma_safety_alert_acks from 004.
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_company_id_id
    ON public.customers (company_id, id);

CREATE TABLE IF NOT EXISTS public.patient_profiles (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    customer_id uuid NOT NULL,
    is_pregnant boolean NOT NULL DEFAULT false,
    is_breastfeeding boolean NOT NULL DEFAULT false,
    allergies jsonb NOT NULL DEFAULT '[]'::jsonb,
    chronic_conditions jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT patient_profiles_company_customer_unique UNIQUE (company_id, customer_id),
    CONSTRAINT patient_profiles_customer_company_fkey
        FOREIGN KEY (company_id, customer_id)
        REFERENCES public.customers (company_id, id) ON DELETE CASCADE,
    CONSTRAINT patient_profiles_allergies_array
        CHECK (jsonb_typeof(allergies) = 'array'),
    CONSTRAINT patient_profiles_conditions_array
        CHECK (jsonb_typeof(chronic_conditions) = 'array')
);

CREATE TABLE IF NOT EXISTS public.prescriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    prescription_number varchar(50) NOT NULL,
    customer_id uuid,
    patient_name varchar(200) NOT NULL,
    prescriber_name varchar(200),
    prescriber_license varchar(50),
    prescribed_date date NOT NULL DEFAULT CURRENT_DATE,
    valid_until date,
    status varchar(20) NOT NULL DEFAULT 'active',
    notes text,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT prescriptions_company_number_unique UNIQUE (company_id, prescription_number),
    CONSTRAINT prescriptions_company_id_unique UNIQUE (company_id, id),
    CONSTRAINT prescriptions_customer_company_fkey
        FOREIGN KEY (company_id, customer_id)
        REFERENCES public.customers (company_id, id) ON DELETE RESTRICT,
    CONSTRAINT prescriptions_status_check
        CHECK (status IN ('active', 'cancelled')),
    CONSTRAINT prescriptions_number_not_empty
        CHECK (btrim(prescription_number) <> ''),
    CONSTRAINT prescriptions_validity_check
        CHECK (valid_until IS NULL OR valid_until >= prescribed_date)
);

CREATE INDEX IF NOT EXISTS idx_prescriptions_company_customer_date
    ON public.prescriptions (company_id, customer_id, prescribed_date DESC);

CREATE TABLE IF NOT EXISTS public.prescription_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id uuid NOT NULL,
    prescription_id uuid NOT NULL,
    product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
    product_name varchar(200) NOT NULL,
    prescribed_quantity numeric(14,3) NOT NULL,
    dispensed_quantity numeric(14,3) NOT NULL DEFAULT 0,
    dosage_instructions text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT prescription_items_prescription_company_fkey
        FOREIGN KEY (company_id, prescription_id)
        REFERENCES public.prescriptions (company_id, id) ON DELETE CASCADE,
    CONSTRAINT prescription_items_quantity_check
        CHECK (prescribed_quantity > 0),
    CONSTRAINT prescription_items_dispensed_check
        CHECK (dispensed_quantity >= 0 AND dispensed_quantity <= prescribed_quantity)
);

CREATE INDEX IF NOT EXISTS idx_prescription_items_prescription
    ON public.prescription_items (company_id, prescription_id);
CREATE INDEX IF NOT EXISTS idx_prescription_items_product
    ON public.prescription_items (company_id, product_id)
    WHERE product_id IS NOT NULL;

ALTER TABLE public.pharma_safety_checks
    ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES public.customers(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS prescription_id uuid REFERENCES public.prescriptions(id) ON DELETE SET NULL;

CREATE OR REPLACE FUNCTION public.fn_seed_pharma_dispensing_setting()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    INSERT INTO public.settings (company_id, key, value)
    VALUES (NEW.id, 'pharma_enforce_prescription', to_jsonb(false))
    ON CONFLICT (company_id, key) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_company_seed_pharma_dispensing_setting ON public.companies;
CREATE TRIGGER trg_company_seed_pharma_dispensing_setting
    AFTER INSERT ON public.companies
    FOR EACH ROW EXECUTE FUNCTION public.fn_seed_pharma_dispensing_setting();

INSERT INTO public.settings (company_id, key, value)
SELECT id, 'pharma_enforce_prescription', to_jsonb(false)
FROM public.companies
ON CONFLICT (company_id, key) DO NOTHING;

INSERT INTO public.permissions (code, name, module) VALUES
    ('pharma.patient.view', 'عرض ملف المريض الصيدلاني', 'pharma_safety'),
    ('pharma.patient.manage', 'إدارة ملف المريض الصيدلاني', 'pharma_safety'),
    ('pharma.prescriptions.view', 'عرض الوصفات الطبية', 'pharma_safety'),
    ('pharma.prescriptions.manage', 'إدارة الوصفات الطبية', 'pharma_safety')
ON CONFLICT (code) DO NOTHING;

COMMENT ON TABLE public.patient_profiles IS
    'Minimal patient safety profile linked to a tenant customer; excludes free-text medical notes.';
COMMENT ON TABLE public.prescriptions IS
    'Company-scoped prescriptions referenced by the existing pharma safety check audit.';
COMMENT ON TABLE public.prescription_items IS
    'Prescription quantities; dispensed quantity is updated atomically by the POS transaction service.';

COMMIT;
