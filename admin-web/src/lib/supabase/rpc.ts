/**
 * RAMYAS JEWELLER - Type-Safe Database RPC Wrappers
 * Enforces business rules and invokes SECURITY DEFINER procedures via Supabase client.
 */

import { getSupabaseBrowserClient } from './client';
import {
  isMaintenanceModeActive,
  getMaintenanceNotice,
  MAINTENANCE_ERROR_CODE,
} from '@/lib/maintenance';
import {
  CreateCustomerWithSchemeParams,
  CreateCustomerWithSchemeResult,
  EnrollCustomerSchemeParams,
  EnrollCustomerSchemeResult,
  RecordInstallmentPaymentParams,
  RecordInstallmentPaymentResult,
  RecordInstallmentPaymentsBulkParams,
  RecordInstallmentPaymentsBulkResult,
  RecordSchemeRedemptionParams,
  RecordSchemeRedemptionResult,
  ProcessEmergencyRefundParams,
  ProcessEmergencyRefundResult,
  AdminResetCustomerPasswordParams,
  AdminResetCustomerPasswordResult,
  PendingPasswordResetRequest,
  CompleteCustomerPasswordResetRequestResult,
  CancelCustomerPasswordResetRequestResult,
  DeleteCustomerAccountParams,
  DeleteCustomerAccountResult,
  UpdateCustomerProfileParams,
  UpdateCustomerProfileResult,
  LinkCustomerFamilyProfilesParams,
  LinkCustomerFamilyProfilesResult,
  UnlinkCustomerFamilyProfilesParams,
  UnlinkCustomerFamilyProfilesResult,
  CustomerFamilyContextResult,
} from '@/types/database';

export interface RpcResponse<T> {
  data: T | null;
  error: string | null;
  rawError?: {
    message?: string;
    code?: string;
    details?: string;
    hint?: string;
  } | null;
}

/**
 * Validates whether the application is in maintenance mode before executing a mutating RPC.
 * Blocks execution with a structured error when active.
 */
function checkMaintenanceGuard<T>(operationName: string): RpcResponse<T> | null {
  if (isMaintenanceModeActive()) {
    const notice = getMaintenanceNotice();
    console.warn(`[MAINTENANCE_GUARD] Blocked administrator write operation: ${operationName}`);
    return {
      data: null,
      error: notice,
      rawError: {
        code: MAINTENANCE_ERROR_CODE,
        message: notice,
      },
    };
  }
  return null;
}

/**
 * Creates a new customer profile and customer record, optionally enrolling them
 * into the 12-Month Diwali Savings Scheme atomically.
 */
export async function createCustomerWithScheme(
  params: CreateCustomerWithSchemeParams
): Promise<RpcResponse<CreateCustomerWithSchemeResult>> {
  const guard = checkMaintenanceGuard<CreateCustomerWithSchemeResult>('createCustomerWithScheme');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const payload = {
      p_full_name: params.p_full_name,
      p_phone_number: params.p_phone_number,
      p_address: params.p_address || null,
      p_city: params.p_city || 'Dindigul',
      p_pincode: params.p_pincode || null,
      p_alternate_phone: params.p_alternate_phone || null,
      p_nominee_name: params.p_nominee_name || null,
      p_nominee_relationship: params.p_nominee_relationship || null,
      p_notes: params.p_notes || null,
      p_enroll_scheme: params.p_enroll_scheme !== false,
      p_start_month: params.p_start_month || null,
      p_link_family_customer_id: params.p_link_family_customer_id || null,
    };

    console.log('[RPC Diagnostic] Invoking create_customer_with_scheme with payload:', payload);

    const { data, error } = await supabase.rpc('create_customer_with_scheme', payload);

    if (error) {
      console.error('[RPC Diagnostic] Exact Supabase RPC Error:', {
        message: error.message,
        code: error.code,
        details: error.details,
        hint: error.hint,
        rawError: error,
      });
      return {
        data: null,
        error: error.message,
        rawError: {
          message: error.message,
          code: error.code,
          details: error.details,
          hint: error.hint,
        },
      };
    }

    console.log('[RPC Diagnostic] RPC Success data:', data);
    return { data: data as CreateCustomerWithSchemeResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to register customer.';
    console.error('[RPC Diagnostic] Caught unexpected exception:', err);
    return { data: null, error: message };
  }
}

/**
 * Enrolls a customer into a 12-month ₹1,000 savings scheme.
 * Atomically generates scheme, 12 installments, pending bonus, welcome notification & audit log.
 */
export async function enrollCustomerScheme(
  params: EnrollCustomerSchemeParams
): Promise<RpcResponse<EnrollCustomerSchemeResult>> {
  const guard = checkMaintenanceGuard<EnrollCustomerSchemeResult>('enrollCustomerScheme');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('enroll_customer_scheme', {
      p_customer_id: params.p_customer_id,
      p_start_month: params.p_start_month,
      p_notes: params.p_notes || null,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as EnrollCustomerSchemeResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to enroll customer in scheme.';
    return { data: null, error: message };
  }
}

/**
 * Records a ₹1,000 monthly installment payment.
 * Automatically verifies 12th payment and awards ₹1,000 completion bonus (Total ₹13,000 maturity value).
 */
export async function recordInstallmentPayment(
  params: RecordInstallmentPaymentParams
): Promise<RpcResponse<RecordInstallmentPaymentResult>> {
  const guard = checkMaintenanceGuard<RecordInstallmentPaymentResult>('recordInstallmentPayment');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('record_installment_payment', {
      p_scheme_id: params.p_scheme_id,
      p_installment_number: params.p_installment_number,
      p_payment_method: params.p_payment_method,
      p_transaction_reference: params.p_transaction_reference || null,
      p_notes: params.p_notes || null,
      p_actual_payment_date: params.p_actual_payment_date || null,
      p_is_historical: params.p_is_historical ?? false,
      p_historical_reason: params.p_historical_reason || null,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as RecordInstallmentPaymentResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to record installment payment.';
    return { data: null, error: message };
  }
}

/**
 * Atomically records multiple consecutive unpaid installments (e.g. overdue + current month)
 * in a single database transaction with shared collection reference and individual receipts.
 */
export async function recordInstallmentPaymentsBulk(
  params: RecordInstallmentPaymentsBulkParams
): Promise<RpcResponse<RecordInstallmentPaymentsBulkResult>> {
  const guard = checkMaintenanceGuard<RecordInstallmentPaymentsBulkResult>('recordInstallmentPaymentsBulk');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('record_installment_payments_bulk', {
      p_scheme_id: params.p_scheme_id,
      p_installment_numbers: params.p_installment_numbers,
      p_payment_method: params.p_payment_method,
      p_transaction_reference: params.p_transaction_reference || null,
      p_notes: params.p_notes || null,
      p_actual_payment_date: params.p_actual_payment_date || null,
      p_idempotency_key: params.p_idempotency_key || null,
    });

    if (error) {
      return {
        data: null,
        error: error.message,
        rawError: {
          message: error.message,
          code: error.code,
          details: error.details,
          hint: error.hint,
        },
      };
    }

    return { data: data as RecordInstallmentPaymentsBulkResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to record bulk installment payments.';
    return { data: null, error: message };
  }
}

/**
 * Records a partial or full scheme redemption against an itemized jewellery purchase invoice.
 */
export async function recordSchemeRedemption(
  params: RecordSchemeRedemptionParams
): Promise<RpcResponse<RecordSchemeRedemptionResult>> {
  const guard = checkMaintenanceGuard<RecordSchemeRedemptionResult>('recordSchemeRedemption');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('record_scheme_redemption', {
      p_scheme_id: params.p_scheme_id,
      p_scheme_amount_used: params.p_scheme_amount_used,
      p_purchase_total: params.p_purchase_total,
      p_invoice_number: params.p_invoice_number,
      p_items: params.p_items,
      p_notes: params.p_notes || null,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as RecordSchemeRedemptionResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to record scheme redemption.';
    return { data: null, error: message };
  }
}

/**
 * Processes an emergency refund authorization (Super-Admin only).
 */
export async function processEmergencyRefund(
  params: ProcessEmergencyRefundParams
): Promise<RpcResponse<ProcessEmergencyRefundResult>> {
  const guard = checkMaintenanceGuard<ProcessEmergencyRefundResult>('processEmergencyRefund');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('process_emergency_refund', {
      p_scheme_id: params.p_scheme_id,
      p_refund_amount: params.p_refund_amount,
      p_refund_notes: params.p_refund_notes || null,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as ProcessEmergencyRefundResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to process emergency refund.';
    return { data: null, error: message };
  }
}

/**
 * Resets a customer's password to a temporary password derived from the last 4 digits of their mobile.
 * Invokes SECURITY DEFINER procedure public.admin_reset_customer_password(uuid).
 */
export async function adminResetCustomerPassword(
  params: AdminResetCustomerPasswordParams
): Promise<RpcResponse<AdminResetCustomerPasswordResult>> {
  const guard = checkMaintenanceGuard<AdminResetCustomerPasswordResult>('adminResetCustomerPassword');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('admin_reset_customer_password', {
      p_customer_id: params.p_customer_id,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as AdminResetCustomerPasswordResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to reset customer password.';
    return { data: null, error: message };
  }
}

/**
 * Retrieves all PENDING customer password reset requests.
 * Invokes SECURITY DEFINER procedure public.get_pending_customer_password_reset_requests().
 */
export async function getPendingCustomerPasswordResetRequests(): Promise<
  RpcResponse<PendingPasswordResetRequest[]>
> {
  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('get_pending_customer_password_reset_requests');

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: (data || []) as PendingPasswordResetRequest[], error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to fetch pending password reset requests.';
    return { data: null, error: message };
  }
}

/**
 * Completes a pending password reset request, issuing a temporary password.
 * Invokes SECURITY DEFINER procedure public.complete_customer_password_reset_request(uuid).
 */
export async function completeCustomerPasswordResetRequest(
  p_request_id: string
): Promise<RpcResponse<CompleteCustomerPasswordResetRequestResult>> {
  const guard = checkMaintenanceGuard<CompleteCustomerPasswordResetRequestResult>('completeCustomerPasswordResetRequest');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('complete_customer_password_reset_request', {
      p_request_id,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as CompleteCustomerPasswordResetRequestResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to complete password reset request.';
    return { data: null, error: message };
  }
}

/**
 * Cancels a pending password reset request.
 * Invokes SECURITY DEFINER procedure public.cancel_customer_password_reset_request(uuid).
 */
export async function cancelCustomerPasswordResetRequest(
  p_request_id: string
): Promise<RpcResponse<CancelCustomerPasswordResetRequestResult>> {
  const guard = checkMaintenanceGuard<CancelCustomerPasswordResetRequestResult>('cancelCustomerPasswordResetRequest');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('cancel_customer_password_reset_request', {
      p_request_id,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as CancelCustomerPasswordResetRequestResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to cancel password reset request.';
    return { data: null, error: message };
  }
}

/**
 * Safely deletes an eligible customer account without financial history.
 * Invokes SECURITY DEFINER procedure public.delete_customer_account(uuid).
 */
export async function deleteCustomerAccount(
  params: DeleteCustomerAccountParams
): Promise<RpcResponse<DeleteCustomerAccountResult>> {
  const guard = checkMaintenanceGuard<DeleteCustomerAccountResult>('deleteCustomerAccount');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('delete_customer_account', {
      p_customer_id: params.p_customer_id,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as DeleteCustomerAccountResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to delete customer account.';
    return { data: null, error: message };
  }
}

/**
 * Updates a customer profile atomically across public.profiles and public.customers.
 * Invokes SECURITY DEFINER procedure public.update_customer_profile(...).
 */
export async function updateCustomerProfile(
  params: UpdateCustomerProfileParams
): Promise<RpcResponse<UpdateCustomerProfileResult>> {
  const guard = checkMaintenanceGuard<UpdateCustomerProfileResult>('updateCustomerProfile');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('update_customer_profile', {
      p_customer_id: params.p_customer_id,
      p_full_name: params.p_full_name,
      p_phone_number: params.p_phone_number,
      p_address: params.p_address || null,
      p_city: params.p_city || 'Coimbatore',
      p_pincode: params.p_pincode || null,
      p_nominee_name: params.p_nominee_name || null,
      p_nominee_relationship: params.p_nominee_relationship || null,
      p_notes: params.p_notes || null,
      p_alternate_phone: params.p_alternate_phone || null,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as UpdateCustomerProfileResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to update customer details.';
    return { data: null, error: message };
  }
}

/**
 * Explicitly links two customer profiles for shared family management.
 * Invokes SECURITY DEFINER procedure public.link_customer_family_profiles(...).
 * Enforces admin authorization and creates mutual authorization mappings in customer_profile_authorizations.
 */
export async function linkCustomerFamilyProfiles(
  params: LinkCustomerFamilyProfilesParams
): Promise<RpcResponse<LinkCustomerFamilyProfilesResult>> {
  const guard = checkMaintenanceGuard<LinkCustomerFamilyProfilesResult>('linkCustomerFamilyProfiles');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('link_customer_family_profiles', {
      p_customer_id_1: params.p_customer_id_1,
      p_customer_id_2: params.p_customer_id_2,
      p_relationship: params.p_relationship || 'FAMILY_MEMBER',
      p_notes: params.p_notes || null,
      p_consent_confirmed: params.p_consent_confirmed,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as LinkCustomerFamilyProfilesResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to link customer family profiles.';
    return { data: null, error: message };
  }
}

/**
 * Removes family authorization link between two customer profiles.
 * Invokes SECURITY DEFINER procedure public.unlink_customer_family_profiles(...).
 */
export async function unlinkCustomerFamilyProfiles(
  params: UnlinkCustomerFamilyProfilesParams
): Promise<RpcResponse<UnlinkCustomerFamilyProfilesResult>> {
  const guard = checkMaintenanceGuard<UnlinkCustomerFamilyProfilesResult>('unlinkCustomerFamilyProfiles');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('unlink_customer_family_profiles', {
      p_customer_id_1: params.p_customer_id_1,
      p_customer_id_2: params.p_customer_id_2,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as UnlinkCustomerFamilyProfilesResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to unlink customer family profiles.';
    return { data: null, error: message };
  }
}

/**
 * Fetches linked family members and unlinked shared-phone candidates for a customer.
 * Invokes SECURITY DEFINER procedure public.get_customer_family_context(p_customer_id).
 */
export async function getCustomerFamilyContext(
  customerId: string
): Promise<RpcResponse<CustomerFamilyContextResult>> {
  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('get_customer_family_context', {
      p_customer_id: customerId,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as CustomerFamilyContextResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to load customer family links.';
    return { data: null, error: message };
  }
}

export interface AdminUpdateSchemeStartMonthResult {
  success: boolean;
  scheme_id: string;
  scheme_code?: string;
  old_start_month?: string;
  new_start_month?: string;
  new_end_month?: string;
  message?: string;
}

/**
 * Updates scheme start month (Option A vs Option B) for a scheme with zero paid installments.
 * Invokes SECURITY DEFINER procedure public.admin_update_scheme_start_month(...).
 */
export async function adminUpdateSchemeStartMonth(params: {
  p_scheme_id: string;
  p_new_start_month: string;
}): Promise<RpcResponse<AdminUpdateSchemeStartMonthResult>> {
  const guard = checkMaintenanceGuard<AdminUpdateSchemeStartMonthResult>('adminUpdateSchemeStartMonth');
  if (guard) return guard;

  try {
    const supabase = getSupabaseBrowserClient();
    const { data, error } = await supabase.rpc('admin_update_scheme_start_month', {
      p_scheme_id: params.p_scheme_id,
      p_new_start_month: params.p_new_start_month,
    });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as unknown as AdminUpdateSchemeStartMonthResult, error: null };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to update scheme start month.';
    return { data: null, error: message };
  }
}
