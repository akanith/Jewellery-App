-- =============================================================================
-- RAMYAS JEWELLER — FAIL-CLOSED ROLLBACK FOR OVERDUE & BULK PAYMENTS FIX
-- Reverts public.record_installment_payment to the prior Path A definition,
-- drops public.record_installment_payments_bulk, and removes additive columns
-- ONLY IF zero post-deployment activity has occurred.
-- =============================================================================

BEGIN;

-- 1. FAIL-CLOSED ROLLBACK SAFETY PRECONDITION GUARD
DO $$
DECLARE
    v_collection_ref_count INTEGER := 0;
    v_idem_key_count INTEGER := 0;
    v_audit_bulk_count INTEGER := 0;
    v_current_payment_count INTEGER := 0;
    v_post_baseline_payments INTEGER := 0;
    v_baseline_payment_count CONSTANT INTEGER := 151;
    v_baseline_cutoff CONSTANT TIMESTAMPTZ := '2026-12-02 09:29:44.237024+00'::TIMESTAMPTZ;
BEGIN
    SELECT count(*) INTO v_audit_bulk_count
    FROM public.audit_logs
    WHERE action IN ('BULK_PAYMENT_RECORDED', 'OVERDUE_PAYMENT_RECORDED');

    IF v_audit_bulk_count > 0 THEN
        RAISE EXCEPTION 'CANNOT_ROLLBACK_BULK_PAYMENTS: % post-deployment bulk/overdue payment audit record(s) found. Forward recovery is required.',
            v_audit_bulk_count
            USING ERRCODE = '55000';
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'payments' AND column_name = 'collection_reference'
    ) THEN
        SELECT count(*) INTO v_collection_ref_count
        FROM public.payments
        WHERE collection_reference IS NOT NULL;

        IF v_collection_ref_count > 0 THEN
            RAISE EXCEPTION 'CANNOT_ROLLBACK_BULK_PAYMENTS: % payment(s) reference a bulk collection_reference. Forward recovery is required.',
                v_collection_ref_count
                USING ERRCODE = '55000';
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'payments' AND column_name = 'idempotency_key'
    ) THEN
        SELECT count(*) INTO v_idem_key_count
        FROM public.payments
        WHERE idempotency_key IS NOT NULL;

        IF v_idem_key_count > 0 THEN
            RAISE EXCEPTION 'CANNOT_ROLLBACK_BULK_PAYMENTS: % payment(s) carry an idempotency_key. Forward recovery is required.',
                v_idem_key_count
                USING ERRCODE = '55000';
        END IF;
    END IF;

    SELECT count(*) INTO v_current_payment_count FROM public.payments;
    SELECT count(*) INTO v_post_baseline_payments
    FROM public.payments
    WHERE created_at > v_baseline_cutoff;

    IF v_post_baseline_payments > 0 OR v_current_payment_count > v_baseline_payment_count THEN
        RAISE EXCEPTION 'CANNOT_ROLLBACK_BULK_PAYMENTS: % new payment(s) created after baseline (% total payments, baseline was %). Forward recovery is required.',
            v_post_baseline_payments, v_current_payment_count, v_baseline_payment_count
            USING ERRCODE = '55000';
    END IF;

    RAISE NOTICE 'Rollback safety preconditions passed: Zero bulk/overdue post-deployment activity detected. Safe to revert.';
END $$;

-- 2. DROP NEW BULK PAYMENT RPC
DROP FUNCTION IF EXISTS public.record_installment_payments_bulk(UUID, INTEGER[], VARCHAR, VARCHAR, TEXT, DATE, VARCHAR);

-- 3. DROP ADDITIVE INDEXES & COLUMNS (Verified unused above)
DROP INDEX IF EXISTS public.uq_payments_scheme_idempotency_installment;
DROP INDEX IF EXISTS public.idx_payments_collection_reference;

ALTER TABLE public.payments
    DROP COLUMN IF EXISTS idempotency_key,
    DROP COLUMN IF EXISTS collection_reference;

-- 4. RESTORE PREVIOUS public.record_installment_payment (Exact Path A definition)
CREATE OR REPLACE FUNCTION public.record_installment_payment(
    p_scheme_id UUID,
    p_installment_number INTEGER,
    p_payment_method VARCHAR(30) DEFAULT 'CASH',
    p_transaction_reference VARCHAR(100) DEFAULT NULL,
    p_notes TEXT DEFAULT NULL,
    p_actual_payment_date DATE DEFAULT NULL,
    p_is_historical BOOLEAN DEFAULT FALSE,
    p_historical_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_admin_id UUID := auth.uid();
    v_scheme RECORD;
    v_installment RECORD;
    v_bonus RECORD;
    v_payment_id UUID;
    v_receipt_number VARCHAR(50);
    v_paid_count INTEGER;
    v_bonus_credited BOOLEAN := FALSE;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_year VARCHAR(4) := pg_catalog.to_char(v_now, 'YYYY');
    v_payment_amount NUMERIC(12, 2);
    v_now_ist_date DATE := (v_now AT TIME ZONE 'Asia/Kolkata')::DATE;
    v_current_month DATE := pg_catalog.date_trunc('month', (v_now AT TIME ZONE 'Asia/Kolkata'))::DATE;
    v_is_nov_2026_window BOOLEAN := (v_now_ist_date >= '2026-11-01'::DATE AND v_now_ist_date <= '2026-11-30'::DATE);
    v_resolved_actual_date DATE;
    v_payment_timestamptz TIMESTAMPTZ;
    v_clean_hist_reason TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_historical_reason, '')), '');
    v_is_historical BOOLEAN := FALSE;
BEGIN
    IF NOT private.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Admin access required';
    END IF;

    IF p_installment_number < 1 OR p_installment_number > 12 THEN
        RAISE EXCEPTION 'Invalid installment number %. Must be between 1 and 12.', p_installment_number;
    END IF;

    IF p_payment_method NOT IN ('CASH', 'GPAY', 'PHONEPE', 'BANK_TRANSFER', 'UPI', 'CARD', 'RAZORPAY', 'OTHER') THEN
        RAISE EXCEPTION 'Invalid payment method %. Supported methods: CASH, GPAY, PHONEPE, BANK_TRANSFER, UPI, CARD, RAZORPAY, OTHER.', p_payment_method;
    END IF;

    SELECT * INTO v_scheme
    FROM public.schemes
    WHERE id = p_scheme_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Scheme enrollment with ID % not found.', p_scheme_id;
    END IF;

    IF v_scheme.status NOT IN ('ACTIVE', 'COMPLETED') THEN
        RAISE EXCEPTION 'Cannot record payment for scheme with status %.', v_scheme.status;
    END IF;

    SELECT * INTO v_installment
    FROM public.scheme_installments
    WHERE scheme_id = p_scheme_id AND installment_number = p_installment_number
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Installment number % not found for scheme %.', p_installment_number, p_scheme_id;
    END IF;

    IF v_installment.status = 'PAID' THEN
        RAISE EXCEPTION 'Installment number % has already been paid on %.', p_installment_number, v_installment.paid_date;
    END IF;

    IF p_installment_number > 1 THEN
        IF EXISTS (
            SELECT 1 FROM public.scheme_installments
            WHERE scheme_id = p_scheme_id
              AND installment_number < p_installment_number
              AND status != 'PAID'
        ) THEN
            RAISE EXCEPTION 'Installment % cannot be paid before earlier installments are settled.', p_installment_number;
        END IF;
    END IF;

    IF v_installment.calendar_month > v_current_month THEN
        RAISE EXCEPTION 'FUTURE_INSTALLMENT_BLOCKED: Installment % for calendar month % cannot be paid before that month begins.',
            p_installment_number, v_installment.calendar_month
            USING ERRCODE = '22023';
    END IF;

    IF v_installment.calendar_month < v_current_month THEN
        IF v_installment.calendar_month = '2026-10-01'::DATE THEN
            IF NOT v_is_nov_2026_window THEN
                RAISE EXCEPTION 'OCTOBER_EXCEPTION_EXPIRED: The October 2026 historical payment window was only active during November 2026 (November 1–30, 2026 IST) and expired on December 1, 2026.'
                    USING ERRCODE = '22023';
            END IF;
        ELSE
            RAISE EXCEPTION 'PRIOR_MONTH_BLOCKED: Historical installment payment is not permitted for calendar month %.',
                v_installment.calendar_month
                USING ERRCODE = '22023';
        END IF;

        v_is_historical := TRUE;
        v_resolved_actual_date := COALESCE(p_actual_payment_date, v_now_ist_date);

        IF v_resolved_actual_date > v_now_ist_date THEN
            RAISE EXCEPTION 'Actual payment date (%) cannot be in the future.', v_resolved_actual_date;
        END IF;

        IF v_resolved_actual_date < v_scheme.start_month THEN
            RAISE EXCEPTION 'Actual payment date (%) cannot precede scheme start month (%).',
                v_resolved_actual_date, v_scheme.start_month;
        END IF;

        IF v_clean_hist_reason IS NULL OR pg_catalog.length(v_clean_hist_reason) < 5 THEN
            RAISE EXCEPTION 'A valid historical reason (minimum 5 characters) is required when recording prior month installment % (%).',
                p_installment_number, v_installment.calendar_month;
        END IF;
    ELSE
        IF p_is_historical IS TRUE THEN
            RAISE EXCEPTION 'Historical payment flag can only be used for prior calendar month installments (earlier than %).',
                v_current_month;
        END IF;

        v_resolved_actual_date := COALESCE(p_actual_payment_date, v_now_ist_date);

        IF v_resolved_actual_date > v_now_ist_date THEN
            RAISE EXCEPTION 'Actual payment date (%) cannot be in the future.', v_resolved_actual_date;
        END IF;

        IF v_resolved_actual_date < v_scheme.start_month THEN
            RAISE EXCEPTION 'Actual payment date (%) cannot precede scheme start month (%).',
                v_resolved_actual_date, v_scheme.start_month;
        END IF;

        IF EXISTS (
            SELECT 1 FROM public.payments
            WHERE scheme_id = p_scheme_id
              AND payment_status = 'SUCCESS'
              AND is_historical = FALSE
              AND pg_catalog.date_trunc('month', (payment_date AT TIME ZONE 'Asia/Kolkata'))::DATE = v_current_month
        ) THEN
            RAISE EXCEPTION 'MONTHLY_LIMIT_EXCEEDED: A regular payment has already been recorded for this scheme in the current calendar month.'
                USING ERRCODE = '23505';
        END IF;

        v_is_historical := FALSE;
    END IF;

    v_payment_amount := COALESCE(v_installment.installment_amount, v_scheme.monthly_installment_amount, 1000.00);
    v_payment_timestamptz := v_now;
    v_receipt_number := 'RJ-RCP-' || v_year || '-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 6));

    INSERT INTO public.payments (
        receipt_number,
        customer_id,
        scheme_id,
        installment_id,
        installment_number,
        amount,
        payment_date,
        payment_method,
        transaction_reference,
        payment_status,
        recorded_by,
        notes,
        is_historical,
        historical_reason,
        actual_payment_date,
        created_at,
        updated_at
    ) VALUES (
        v_receipt_number,
        v_scheme.customer_id,
        p_scheme_id,
        v_installment.id,
        p_installment_number,
        v_payment_amount,
        v_payment_timestamptz,
        p_payment_method,
        p_transaction_reference,
        'SUCCESS',
        v_admin_id,
        p_notes,
        v_is_historical,
        CASE WHEN v_is_historical THEN v_clean_hist_reason ELSE NULL END,
        v_resolved_actual_date,
        v_now,
        v_now
    ) RETURNING id INTO v_payment_id;

    UPDATE public.scheme_installments
    SET status = 'PAID',
        paid_amount = v_payment_amount,
        paid_date = v_now,
        updated_at = v_now
    WHERE id = v_installment.id;

    SELECT pg_catalog.count(*) INTO v_paid_count
    FROM public.scheme_installments
    WHERE scheme_id = p_scheme_id AND status = 'PAID';

    IF v_paid_count = 12 THEN
        INSERT INTO public.scheme_bonuses (
            scheme_id,
            customer_id,
            bonus_amount,
            is_eligible,
            status,
            credited_date,
            credited_by,
            created_at,
            updated_at
        ) VALUES (
            p_scheme_id,
            v_scheme.customer_id,
            COALESCE(v_scheme.bonus_amount, 1000.00),
            TRUE,
            'CREDITED',
            v_now,
            v_admin_id,
            v_now,
            v_now
        )
        ON CONFLICT (scheme_id) DO UPDATE
        SET is_eligible = TRUE,
            status = 'CREDITED',
            bonus_amount = COALESCE(v_scheme.bonus_amount, 1000.00),
            credited_date = v_now,
            credited_by = v_admin_id,
            updated_at = v_now
        RETURNING * INTO v_bonus;

        UPDATE public.schemes
        SET status = 'MATURED',
            updated_at = v_now
        WHERE id = p_scheme_id;

        INSERT INTO public.notifications (
            customer_id,
            scheme_id,
            title,
            message,
            notification_type,
            created_at
        ) VALUES (
            v_scheme.customer_id,
            p_scheme_id,
            'Scheme Matured!',
            'Congratulations! You have completed all 12 installments. Your ₹1,000 bonus has been credited and your scheme is now matured with a total value of ₹13,000.',
            'SCHEME_MATURED',
            v_now
        );

        v_bonus_credited := TRUE;
    END IF;

    INSERT INTO public.notifications (
        customer_id,
        scheme_id,
        title,
        message,
        notification_type,
        created_at
    ) VALUES (
        v_scheme.customer_id,
        p_scheme_id,
        'Installment Payment Received',
        'Payment of ₹' || v_payment_amount || ' for installment #' || p_installment_number || ' has been recorded. Receipt: ' || v_receipt_number,
        'PAYMENT_RECORDED',
        v_now
    );

    PERFORM private.log_audit(
        v_admin_id,
        CASE WHEN v_is_historical THEN 'RECORD_HISTORICAL_PAYMENT' ELSE 'PAYMENT_RECORDED' END,
        'payments',
        v_payment_id,
        NULL,
        pg_catalog.json_build_object(
            'receipt_number', v_receipt_number,
            'scheme_id', p_scheme_id,
            'installment_number', p_installment_number,
            'calendar_month', v_installment.calendar_month,
            'amount', v_payment_amount,
            'bonus_credited', v_bonus_credited,
            'paid_count', v_paid_count,
            'is_historical', v_is_historical,
            'historical_reason', CASE WHEN v_is_historical THEN v_clean_hist_reason ELSE NULL END,
            'actual_payment_date', v_resolved_actual_date
        )::jsonb,
        pg_catalog.json_build_object('method', p_payment_method, 'recorded_at', v_now)::jsonb
    );

    RETURN pg_catalog.json_build_object(
        'success', true,
        'payment_id', v_payment_id,
        'receipt_number', v_receipt_number,
        'installment_number', p_installment_number,
        'calendar_month', v_installment.calendar_month,
        'amount', v_payment_amount,
        'bonus_credited', v_bonus_credited,
        'paid_count', v_paid_count,
        'is_historical', v_is_historical,
        'actual_payment_date', v_resolved_actual_date,
        'payment_date', v_payment_timestamptz,
        'recorded_at', v_now,
        'status', CASE WHEN v_paid_count = 12 AND v_bonus_credited THEN 'MATURED' ELSE 'ACTIVE' END,
        'message', 'Installment #' || p_installment_number || ' paid successfully.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_installment_payment(UUID, INTEGER, VARCHAR, VARCHAR, TEXT, DATE, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_installment_payment(UUID, INTEGER, VARCHAR, VARCHAR, TEXT, DATE, BOOLEAN, TEXT) TO authenticated, service_role, postgres;

NOTIFY pgrst, 'reload schema';

COMMIT;
