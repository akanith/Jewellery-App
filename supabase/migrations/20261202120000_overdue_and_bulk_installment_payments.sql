-- =============================================================================
-- RAMYAS JEWELLER — OVERDUE & ATOMIC BULK INSTALLMENT PAYMENTS MIGRATION
-- Target: Production Supabase yjpbswsgtbmgageburmy (Additive & Backwards-Compatible)
-- ZERO Razorpay Orders / Webhooks dependencies.
--
-- BUSINESS & FINANCIAL INTEGRITY GUARANTEES:
-- 1. Allows genuine overdue installments (calendar_month < current IST month)
--    to be collected individually or together with the current month in one
--    atomic transaction using the actual Asia/Kolkata collection date.
-- 2. Does NOT require staff to invent a historical payment date or audit note
--    for overdue collections settled today (is_historical remains FALSE unless
--    explicitly invoked for historical catch-up).
-- 3. Adds nullable collection_reference & idempotency_key columns on payments
--    to associate receipts from a single multi-installment collection and
--    prevent duplicate submissions.
-- 4. Introduces public.record_installment_payments_bulk(...) to atomically
--    validate, lock, settle, receipt-generate, notify, and audit multiple
--    consecutive unpaid installments up to the current IST month.
-- 5. Strictly forbids skipping earlier unpaid installments, duplicate
--    installment payments, duplicate submissions, and future calendar months.
-- 6. Preserves installment calendar_month, scheme start_month, end_month,
--    maturity calculation, and 12th-installment ₹1,000 bonus crediting.
-- =============================================================================

BEGIN;

-- 1. Ensure obsolete monthly wall-clock index remains dropped
DROP INDEX IF EXISTS public.uq_payments_scheme_calendar_month;

-- 2. Add collection grouping & idempotency support columns to public.payments
ALTER TABLE public.payments
    ADD COLUMN IF NOT EXISTS collection_reference VARCHAR(64) DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(100) DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_collection_reference
    ON public.payments (collection_reference)
    WHERE collection_reference IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_scheme_idempotency_installment
    ON public.payments (scheme_id, idempotency_key, installment_id)
    WHERE idempotency_key IS NOT NULL;

-- 3. Upgrade public.record_installment_payment (preserves exact existing signature)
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
    v_resolved_actual_date DATE;
    v_payment_timestamptz TIMESTAMPTZ;
    v_clean_hist_reason TEXT := NULLIF(pg_catalog.btrim(COALESCE(p_historical_reason, '')), '');
    v_is_historical BOOLEAN := FALSE;
    v_attempt_idx INTEGER := 0;
BEGIN
    -- 1. Authorization Check (Must be an authenticated administrator)
    IF NOT private.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Admin access required';
    END IF;

    -- 2. Validate installment number boundary
    IF p_installment_number IS NULL OR p_installment_number < 1 OR p_installment_number > 12 THEN
        RAISE EXCEPTION 'Invalid installment number %. Must be between 1 and 12.', p_installment_number;
    END IF;

    -- 3. Validate payment method
    IF p_payment_method NOT IN ('CASH', 'GPAY', 'PHONEPE', 'BANK_TRANSFER', 'UPI', 'CARD', 'RAZORPAY', 'OTHER') THEN
        RAISE EXCEPTION 'Invalid payment method %. Supported methods: CASH, GPAY, PHONEPE, BANK_TRANSFER, UPI, CARD, RAZORPAY, OTHER.', p_payment_method;
    END IF;

    -- 4. Lock scheme record for concurrency protection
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

    -- 5. Lock and verify installment slot
    SELECT * INTO v_installment
    FROM public.scheme_installments
    WHERE scheme_id = p_scheme_id AND installment_number = p_installment_number
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Installment number % not found for scheme %.', p_installment_number, p_scheme_id;
    END IF;

    IF v_installment.status = 'PAID' THEN
        RAISE EXCEPTION 'Installment number % has already been paid on %.', p_installment_number, v_installment.paid_date
            USING ERRCODE = '23505';
    END IF;

    -- Sequential payment requirement: Prior installments must be settled first
    IF p_installment_number > 1 THEN
        IF EXISTS (
            SELECT 1 FROM public.scheme_installments
            WHERE scheme_id = p_scheme_id
              AND installment_number < p_installment_number
              AND status != 'PAID'
        ) THEN
            RAISE EXCEPTION 'SKIPPED_INSTALLMENT_BLOCKED: Installment % cannot be paid before earlier installments are settled.', p_installment_number
                USING ERRCODE = '22023';
        END IF;
    END IF;

    -- Prevent paying future calendar month installments (Advance payments strictly forbidden)
    IF v_installment.calendar_month > v_current_month THEN
        RAISE EXCEPTION 'FUTURE_INSTALLMENT_BLOCKED: Installment % for calendar month % cannot be paid before that month begins.',
            p_installment_number, v_installment.calendar_month
            USING ERRCODE = '22023';
    END IF;

    -- 6. Actual Payment Date Validation (Asia/Kolkata, never silently backdated)
    v_resolved_actual_date := COALESCE(p_actual_payment_date, v_now_ist_date);

    IF v_resolved_actual_date > v_now_ist_date THEN
        RAISE EXCEPTION 'Actual payment date (%) cannot be in the future.', v_resolved_actual_date;
    END IF;

    IF v_resolved_actual_date < v_scheme.start_month THEN
        RAISE EXCEPTION 'Actual payment date (%) cannot precede scheme start month (%).',
            v_resolved_actual_date, v_scheme.start_month;
    END IF;

    -- Classification: Prior-month overdue settlements recorded today are standard collections
    -- unless the caller explicitly classifies a genuine historical entry.
    IF v_installment.calendar_month < v_current_month THEN
        IF p_is_historical IS TRUE THEN
            IF v_clean_hist_reason IS NULL OR pg_catalog.length(v_clean_hist_reason) < 5 THEN
                RAISE EXCEPTION 'A valid historical reason (minimum 5 characters) is required when recording prior month installment % as historical (%).',
                    p_installment_number, v_installment.calendar_month;
            END IF;
            v_is_historical := TRUE;
        ELSE
            v_is_historical := FALSE;
        END IF;
    ELSE
        IF p_is_historical IS TRUE THEN
            RAISE EXCEPTION 'Historical payment flag can only be used for prior calendar month installments (earlier than %).',
                v_current_month;
        END IF;
        v_is_historical := FALSE;
    END IF;

    -- 7. Resolve payment parameters and timestamps (strictly un-backdated system timestamps)
    v_payment_amount := COALESCE(v_installment.installment_amount, v_scheme.monthly_installment_amount, 1000.00);
    v_payment_timestamptz := v_now;

    -- 8. Generate collision-safe unique receipt number (RJ-RCP-YYYY-XXXXXX)
    LOOP
        v_attempt_idx := v_attempt_idx + 1;
        v_receipt_number := 'RJ-RCP-' || v_year || '-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 6));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.payments WHERE receipt_number = v_receipt_number) OR v_attempt_idx >= 10;
    END LOOP;

    -- 9. Insert payment record into canonical ledger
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

    -- 10. Update installment status
    UPDATE public.scheme_installments
    SET status = 'PAID',
        paid_amount = v_payment_amount,
        paid_date = v_now,
        updated_at = v_now
    WHERE id = v_installment.id;

    -- 11. Audit total paid installments for completion & bonus triggering
    SELECT pg_catalog.count(*) INTO v_paid_count
    FROM public.scheme_installments
    WHERE scheme_id = p_scheme_id AND status = 'PAID';

    -- 12. Bonus Guarantee on 12th completed installment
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

    -- 13. Create standard payment notification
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
        'Payment of ₹' || v_payment_amount || ' for installment #' || p_installment_number || ' (' || pg_catalog.to_char(v_installment.calendar_month, 'Mon YYYY') || ') has been recorded. Receipt: ' || v_receipt_number,
        'PAYMENT_RECORDED',
        v_now
    );

    -- 14. Append audit log
    PERFORM private.log_audit(
        v_admin_id,
        CASE
            WHEN v_is_historical THEN 'RECORD_HISTORICAL_PAYMENT'
            WHEN v_installment.calendar_month < v_current_month THEN 'OVERDUE_PAYMENT_RECORDED'
            ELSE 'PAYMENT_RECORDED'
        END,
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

-- 4. NEW ATOMIC BULK RPC: public.record_installment_payments_bulk
CREATE OR REPLACE FUNCTION public.record_installment_payments_bulk(
    p_scheme_id UUID,
    p_installment_numbers INTEGER[],
    p_payment_method VARCHAR(30) DEFAULT 'CASH',
    p_transaction_reference VARCHAR(100) DEFAULT NULL,
    p_notes TEXT DEFAULT NULL,
    p_actual_payment_date DATE DEFAULT NULL,
    p_idempotency_key VARCHAR(100) DEFAULT NULL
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
    v_sorted_numbers INTEGER[];
    v_earliest_unpaid INTEGER;
    v_num INTEGER;
    v_idx INTEGER;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_year VARCHAR(4) := pg_catalog.to_char(v_now, 'YYYY');
    v_now_ist_date DATE := (v_now AT TIME ZONE 'Asia/Kolkata')::DATE;
    v_current_month DATE := pg_catalog.date_trunc('month', (v_now AT TIME ZONE 'Asia/Kolkata'))::DATE;
    v_resolved_actual_date DATE;
    v_collection_ref VARCHAR(64);
    v_clean_tx_ref VARCHAR(100);
    v_clean_idem_key VARCHAR(100);
    v_payment_id UUID;
    v_receipt_number VARCHAR(50);
    v_payment_amount NUMERIC(12, 2);
    v_total_amount NUMERIC(12, 2) := 0;
    v_paid_count INTEGER := 0;
    v_bonus_credited BOOLEAN := FALSE;
    v_receipt_numbers TEXT[] := ARRAY[]::TEXT[];
    v_calendar_months DATE[] := ARRAY[]::DATE[];
    v_payment_entries JSONB := '[]'::jsonb;
    v_attempt_idx INTEGER;
    v_inst_count INTEGER;
    v_months_summary TEXT := '';
    v_receipts_summary TEXT := '';
BEGIN
    -- 1. Authorization Check (Must be an authenticated administrator)
    IF NOT private.is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Admin access required';
    END IF;

    -- 2. Validate installment array input
    IF p_installment_numbers IS NULL OR pg_catalog.array_length(p_installment_numbers, 1) IS NULL THEN
        RAISE EXCEPTION 'Installment list cannot be empty.'
            USING ERRCODE = '22023';
    END IF;

    v_inst_count := pg_catalog.array_length(p_installment_numbers, 1);

    IF v_inst_count < 1 OR v_inst_count > 12 THEN
        RAISE EXCEPTION 'Invalid installment collection count %. Must be between 1 and 12.', v_inst_count
            USING ERRCODE = '22023';
    END IF;

    FOREACH v_num IN ARRAY p_installment_numbers LOOP
        IF v_num IS NULL OR v_num < 1 OR v_num > 12 THEN
            RAISE EXCEPTION 'Invalid installment number %. Must be between 1 and 12.', v_num
                USING ERRCODE = '22023';
        END IF;
    END LOOP;

    -- Deduplicate & sort ascending to enforce uniqueness and strict consecutiveness
    SELECT pg_catalog.array_agg(n ORDER BY n ASC) INTO v_sorted_numbers
    FROM (
        SELECT DISTINCT unnested AS n
        FROM pg_catalog.unnest(p_installment_numbers) AS unnested
    ) dedup;

    IF pg_catalog.array_length(v_sorted_numbers, 1) <> v_inst_count THEN
        RAISE EXCEPTION 'DUPLICATE_INSTALLMENT_IN_REQUEST: Duplicate installment numbers are not permitted in one collection.'
            USING ERRCODE = '22023';
    END IF;

    IF v_inst_count > 1 THEN
        FOR v_idx IN 2..v_inst_count LOOP
            IF v_sorted_numbers[v_idx] <> v_sorted_numbers[v_idx - 1] + 1 THEN
                RAISE EXCEPTION 'SKIPPED_INSTALLMENT_BLOCKED: Selected installments (%) must be consecutive without gaps.',
                    pg_catalog.array_to_string(v_sorted_numbers, ', ')
                    USING ERRCODE = '22023';
            END IF;
        END LOOP;
    END IF;

    -- 3. Validate payment method
    IF p_payment_method NOT IN ('CASH', 'GPAY', 'PHONEPE', 'BANK_TRANSFER', 'UPI', 'CARD', 'RAZORPAY', 'OTHER') THEN
        RAISE EXCEPTION 'Invalid payment method %. Supported methods: CASH, GPAY, PHONEPE, BANK_TRANSFER, UPI, CARD, RAZORPAY, OTHER.', p_payment_method;
    END IF;

    -- 4. Validate Actual Payment Date (Asia/Kolkata, never in the future)
    v_resolved_actual_date := COALESCE(p_actual_payment_date, v_now_ist_date);

    IF v_resolved_actual_date > v_now_ist_date THEN
        RAISE EXCEPTION 'Actual payment date (%) cannot be in the future.', v_resolved_actual_date;
    END IF;

    -- 5. Lock target scheme row first (canonical lock order prevents deadlocks)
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

    IF v_resolved_actual_date < v_scheme.start_month THEN
        RAISE EXCEPTION 'Actual payment date (%) cannot precede scheme start month (%).',
            v_resolved_actual_date, v_scheme.start_month;
    END IF;

    -- 6. Duplicate submission / idempotency guard
    v_clean_idem_key := NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), '');
    IF v_clean_idem_key IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM public.payments
            WHERE scheme_id = p_scheme_id
              AND idempotency_key = v_clean_idem_key
        ) THEN
            RAISE EXCEPTION 'DUPLICATE_SUBMISSION: Collection request (%) has already been processed.', v_clean_idem_key
                USING ERRCODE = '23505';
        END IF;
    END IF;

    -- 7. Lock all scheme installments in deterministic ascending order
    PERFORM 1
    FROM public.scheme_installments
    WHERE scheme_id = p_scheme_id
    ORDER BY installment_number ASC
    FOR UPDATE;

    -- Identify earliest unpaid installment
    SELECT installment_number INTO v_earliest_unpaid
    FROM public.scheme_installments
    WHERE scheme_id = p_scheme_id AND status != 'PAID'
    ORDER BY installment_number ASC
    LIMIT 1;

    IF v_earliest_unpaid IS NULL THEN
        RAISE EXCEPTION 'All installments for scheme % are already paid.', p_scheme_id
            USING ERRCODE = '23505';
    END IF;

    -- Strict check: cannot skip earlier unpaid installment(s)
    IF v_sorted_numbers[1] > v_earliest_unpaid THEN
        RAISE EXCEPTION 'SKIPPED_INSTALLMENT_BLOCKED: Installment #% cannot be paid before earlier unpaid Installment #% is settled.',
            v_sorted_numbers[1], v_earliest_unpaid
            USING ERRCODE = '22023';
    END IF;

    -- Pre-validate every requested installment before performing any writes
    FOREACH v_num IN ARRAY v_sorted_numbers LOOP
        SELECT * INTO v_installment
        FROM public.scheme_installments
        WHERE scheme_id = p_scheme_id AND installment_number = v_num;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Installment number % not found for scheme %.', v_num, p_scheme_id;
        END IF;

        IF v_installment.status = 'PAID' THEN
            RAISE EXCEPTION 'Installment number % has already been paid on %.', v_num, v_installment.paid_date
                USING ERRCODE = '23505';
        END IF;

        IF v_installment.calendar_month > v_current_month THEN
            RAISE EXCEPTION 'FUTURE_INSTALLMENT_BLOCKED: Installment % for calendar month % cannot be paid before that month begins.',
                v_num, v_installment.calendar_month
                USING ERRCODE = '22023';
        END IF;
    END LOOP;

    -- 8. Generate shared collection reference for all receipts in this collection
    v_attempt_idx := 0;
    LOOP
        v_attempt_idx := v_attempt_idx + 1;
        v_collection_ref := 'RJ-COL-' || v_year || '-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 8));
        EXIT WHEN NOT EXISTS (SELECT 1 FROM public.payments WHERE collection_reference = v_collection_ref) OR v_attempt_idx >= 10;
    END LOOP;

    v_clean_tx_ref := COALESCE(NULLIF(pg_catalog.btrim(COALESCE(p_transaction_reference, '')), ''), v_collection_ref);

    -- 9. Process each selected installment atomically
    FOREACH v_num IN ARRAY v_sorted_numbers LOOP
        SELECT * INTO v_installment
        FROM public.scheme_installments
        WHERE scheme_id = p_scheme_id AND installment_number = v_num;

        v_payment_amount := COALESCE(v_installment.installment_amount, v_scheme.monthly_installment_amount, 1000.00);

        v_attempt_idx := 0;
        LOOP
            v_attempt_idx := v_attempt_idx + 1;
            v_receipt_number := 'RJ-RCP-' || v_year || '-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.md5(pg_catalog.gen_random_uuid()::text), 1, 6));
            EXIT WHEN NOT EXISTS (SELECT 1 FROM public.payments WHERE receipt_number = v_receipt_number) OR v_attempt_idx >= 10;
        END LOOP;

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
            collection_reference,
            idempotency_key,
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
            v_num,
            v_payment_amount,
            v_now,
            p_payment_method,
            v_clean_tx_ref,
            v_collection_ref,
            v_clean_idem_key,
            'SUCCESS',
            v_admin_id,
            p_notes,
            FALSE,
            NULL,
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

        v_total_amount := v_total_amount + v_payment_amount;
        v_receipt_numbers := pg_catalog.array_append(v_receipt_numbers, v_receipt_number);
        v_calendar_months := pg_catalog.array_append(v_calendar_months, v_installment.calendar_month);
        v_payment_entries := v_payment_entries || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
                'payment_id', v_payment_id,
                'receipt_number', v_receipt_number,
                'installment_number', v_num,
                'calendar_month', v_installment.calendar_month,
                'amount', v_payment_amount,
                'collection_reference', v_collection_ref,
                'actual_payment_date', v_resolved_actual_date
            )
        );

        IF v_months_summary <> '' THEN
            v_months_summary := v_months_summary || ', ';
            v_receipts_summary := v_receipts_summary || ', ';
        END IF;
        v_months_summary := v_months_summary || '#' || v_num || ' (' || pg_catalog.to_char(v_installment.calendar_month, 'Mon YYYY') || ')';
        v_receipts_summary := v_receipts_summary || v_receipt_number;

        PERFORM private.log_audit(
            v_admin_id,
            CASE
                WHEN v_inst_count > 1 THEN 'BULK_PAYMENT_RECORDED'
                WHEN v_installment.calendar_month < v_current_month THEN 'OVERDUE_PAYMENT_RECORDED'
                ELSE 'PAYMENT_RECORDED'
            END,
            'payments',
            v_payment_id,
            NULL,
            pg_catalog.json_build_object(
                'receipt_number', v_receipt_number,
                'collection_reference', v_collection_ref,
                'idempotency_key', v_clean_idem_key,
                'scheme_id', p_scheme_id,
                'installment_number', v_num,
                'calendar_month', v_installment.calendar_month,
                'amount', v_payment_amount,
                'is_overdue_settlement', (v_installment.calendar_month < v_current_month),
                'actual_payment_date', v_resolved_actual_date
            )::jsonb,
            pg_catalog.json_build_object(
                'method', p_payment_method,
                'collection_reference', v_collection_ref,
                'collection_installments', v_sorted_numbers,
                'collection_total_amount', v_total_amount,
                'recorded_at', v_now
            )::jsonb
        );
    END LOOP;

    -- 10. Audit total paid installments for completion & bonus triggering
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

    -- 11. Create payment confirmation notification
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
        CASE WHEN v_inst_count > 1 THEN 'Multiple Installment Payments Received' ELSE 'Installment Payment Received' END,
        'Payment of ₹' || v_total_amount || ' for installment(s) ' || v_months_summary || ' has been recorded. Receipt(s): ' || v_receipts_summary || ' (Ref: ' || v_collection_ref || ').',
        'PAYMENT_RECORDED',
        v_now
    );

    RETURN pg_catalog.jsonb_build_object(
        'success', true,
        'collection_reference', v_collection_ref,
        'scheme_id', p_scheme_id,
        'installment_count', v_inst_count,
        'installment_numbers', v_sorted_numbers,
        'calendar_months', v_calendar_months,
        'total_amount', v_total_amount,
        'receipt_number', v_receipt_numbers[1],
        'receipt_numbers', v_receipt_numbers,
        'payments', v_payment_entries,
        'paid_count', v_paid_count,
        'bonus_credited', v_bonus_credited,
        'actual_payment_date', v_resolved_actual_date,
        'payment_date', v_now,
        'recorded_at', v_now,
        'status', CASE WHEN v_paid_count = 12 AND v_bonus_credited THEN 'MATURED' ELSE 'ACTIVE' END,
        'message', v_inst_count || ' installment(s) (' || v_months_summary || ') collected totaling ₹' || v_total_amount || '.'
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_installment_payments_bulk(UUID, INTEGER[], VARCHAR, VARCHAR, TEXT, DATE, VARCHAR) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_installment_payments_bulk(UUID, INTEGER[], VARCHAR, VARCHAR, TEXT, DATE, VARCHAR) TO authenticated, service_role, postgres;

-- 5. Signal PostgREST to reload schema cache
NOTIFY pgrst, 'reload schema';

COMMIT;
