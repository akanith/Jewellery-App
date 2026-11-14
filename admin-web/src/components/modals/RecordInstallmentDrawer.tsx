'use client';

/**
 * RAMYAS JEWELLER - Record Installment Slide-over Drawer
 * Production Right-Side Slide-Over Drawer with Live Customer Search,
 * Explicit Multi-Scheme Selector, Scheme-Scoped Installment Selection,
 * Fixed ₹1,000 Amount, 7 Payment Method Selection Cards, and Real Supabase RPC Integration.
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X,
  CreditCard,
  Calendar,
  Banknote,
  Smartphone,
  Landmark,
  CheckCircle2,
  Check,
  AlertCircle,
  Search,
  Loader2,
  UserCheck,
  QrCode,
  Layers,
  ArrowLeft,
  ChevronRight,
  Lock,
} from 'lucide-react';
import { formatCurrency, formatDate, formatMonthYear } from '@/lib/formatters';
import { PaymentMethod } from '@/types/database';
import { recordInstallmentPayment, adminUpdateSchemeStartMonth } from '@/lib/supabase/rpc';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';

export interface RecordInstallmentCustomerProp {
  name: string;
  id: string; // customer_code or uuid
  phone: string;
  schemeName?: string;
  avatarUrl?: string;
}

export interface RecordInstallmentSchemeProp {
  id: string;
  paidMonths: number;
  totalMonths: number;
  paidAmount: number;
  remainingAmount: number;
  bonusAmount: number;
  eligibleValue: number;
  currentInstallmentNumber: number;
  currentMonthName: string;
  isCurrentMonthPaid?: boolean;
}

interface RecordInstallmentDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  customer?: RecordInstallmentCustomerProp;
  scheme?: RecordInstallmentSchemeProp;
  onSuccess?: (receiptNumber: string) => void;
  onSchemeUpdated?: (schemeId: string) => void;
}

export interface DrawerInstallment {
  id: string;
  scheme_id: string;
  customer_id: string;
  installment_number: number;
  calendar_month: string;
  due_date: string;
  status: 'PENDING' | 'PAID';
  installment_amount: number;
  paid_amount: number;
  paid_date?: string | null;
}

export interface DrawerScheme {
  id: string;
  customer_id: string;
  scheme_code: string;
  slot_number: number | null;
  status: string;
  monthly_installment_amount: number;
  total_installments: number;
  target_contribution: number;
  bonus_amount: number;
  maturity_amount: number;
  start_month: string;
  end_month: string;
  created_at: string;
  scheme_installments: DrawerInstallment[];
}

export interface DrawerCustomer {
  id: string;
  customer_code: string;
  full_name: string;
  phone_number: string;
  city: string | null;
  schemes: DrawerScheme[];
}

interface RawInstallmentQueryRow {
  id: string;
  scheme_id: string;
  customer_id: string;
  installment_number: number | string;
  calendar_month: string;
  due_date: string;
  status: string;
  installment_amount?: number | string;
  paid_amount?: number | string;
  paid_date?: string | null;
}

interface RawSchemeQueryRow {
  id: string;
  customer_id?: string;
  scheme_code: string;
  slot_number?: number | string | null;
  status: string;
  monthly_installment_amount?: number | string;
  total_installments?: number | string;
  target_contribution?: number | string;
  bonus_amount?: number | string;
  maturity_amount?: number | string;
  start_month: string;
  end_month: string;
  created_at: string;
  scheme_installments?: RawInstallmentQueryRow[];
}

interface RawCustomerQueryRow {
  id: string;
  customer_code: string;
  full_name: string;
  phone_number: string;
  city: string | null;
  schemes?: RawSchemeQueryRow[];
}

export default function RecordInstallmentDrawer({
  isOpen,
  onClose,
  customer: preselectedCustomer,
  scheme: preselectedScheme,
  onSuccess,
  onSchemeUpdated,
}: RecordInstallmentDrawerProps) {
  // Search State
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<DrawerCustomer[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchHasRun, setSearchHasRun] = useState(false);

  // Selected Entities
  const [selectedCustomer, setSelectedCustomer] = useState<DrawerCustomer | null>(null);
  const [selectedScheme, setSelectedScheme] = useState<DrawerScheme | null>(null);
  const [selectedInstallmentNumber, setSelectedInstallmentNumber] = useState<number | null>(null);

  // Starting Month Management
  const [stagedStartMonth, setStagedStartMonth] = useState<string>('');
  const [isSavingStartMonth, setIsSavingStartMonth] = useState(false);
  const [startMonthSaveSuccess, setStartMonthSaveSuccess] = useState<string | null>(null);
  const [startMonthSaveError, setStartMonthSaveError] = useState<string | null>(null);

  // Payment Form State
  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>('CASH');
  const [paymentDate, setPaymentDate] = useState(() => {
    const today = new Date();
    return today.toISOString().split('T')[0];
  });
  const [transactionRef, setTransactionRef] = useState('');
  const [notes, setNotes] = useState('');
  const [historicalReason, setHistoricalReason] = useState('Diwali scheme launch historical payment');

  // Submission & Feedback State
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Current Calendar Month YYYY-MM-01 String
  const now = new Date();
  const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;

  // Reset drawer state when isOpen transitions
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (isOpen !== prevIsOpen) {
    setPrevIsOpen(isOpen);
    if (isOpen) {
      setSearchQuery('');
      setSearchResults([]);
      setIsSearching(false);
      setSearchHasRun(false);
      setSelectedCustomer(null);
      setSelectedScheme(null);
      setSelectedInstallmentNumber(preselectedScheme ? preselectedScheme.currentInstallmentNumber : null);
      setStagedStartMonth('');
      setIsSavingStartMonth(false);
      setStartMonthSaveSuccess(null);
      setStartMonthSaveError(null);
      setSelectedMethod('CASH');
      setTransactionRef('');
      setNotes('');
      setHistoricalReason('Diwali scheme launch historical payment');
      setErrorMessage(null);
      setSuccessMessage(null);
      setIsSubmitting(false);
    }
  }

  // Search Supabase Customers with their complete schemes & installments
  const handleSearch = useCallback(async (query: string) => {
    if (!query.trim()) {
      setSearchResults([]);
      setSearchHasRun(false);
      return;
    }

    setIsSearching(true);
    setSearchHasRun(true);

    try {
      const supabase = getSupabaseBrowserClient();
      const q = query.trim();

      let rawCustomerRows: RawCustomerQueryRow[] = [];
      let queryErr: { code?: string; message?: string } | null = null;

      const primaryRes = await supabase
        .from('customers')
        .select(`
          id,
          customer_code,
          full_name,
          phone_number,
          city,
          schemes (
            id,
            customer_id,
            scheme_code,
            slot_number,
            status,
            monthly_installment_amount,
            total_installments,
            target_contribution,
            bonus_amount,
            maturity_amount,
            start_month,
            end_month,
            created_at,
            scheme_installments (
              id,
              scheme_id,
              customer_id,
              installment_number,
              calendar_month,
              due_date,
              status,
              installment_amount,
              paid_amount,
              paid_date
            )
          )
        `)
        .or(`full_name.ilike.%${q}%,phone_number.ilike.%${q}%,customer_code.ilike.%${q}%`)
        .limit(10);

      if (!primaryRes.error && primaryRes.data) {
        rawCustomerRows = primaryRes.data as unknown as RawCustomerQueryRow[];
      } else if (
        primaryRes.error &&
        (primaryRes.error.code === '42703' || primaryRes.error.message?.includes('slot_number'))
      ) {
        // Gracefully handle pre-migration database if slot_number column does not exist yet (PostgreSQL error 42703)
        const fallbackRes = await supabase
          .from('customers')
          .select(`
            id,
            customer_code,
            full_name,
            phone_number,
            city,
            schemes (
              id,
              customer_id,
              scheme_code,
              status,
              monthly_installment_amount,
              total_installments,
              target_contribution,
              bonus_amount,
              maturity_amount,
              start_month,
              end_month,
              created_at,
              scheme_installments (
                id,
                scheme_id,
                customer_id,
                installment_number,
                calendar_month,
                due_date,
                status,
                installment_amount,
                paid_amount,
                paid_date
              )
            )
          `)
          .or(`full_name.ilike.%${q}%,phone_number.ilike.%${q}%,customer_code.ilike.%${q}%`)
          .limit(10);

        if (!fallbackRes.error && fallbackRes.data) {
          rawCustomerRows = fallbackRes.data as unknown as RawCustomerQueryRow[];
        } else {
          queryErr = fallbackRes.error;
        }
      } else {
        queryErr = primaryRes.error;
      }

      if (queryErr) throw queryErr;

      // Transform response ensuring structured, typesafe objects
      const customers: DrawerCustomer[] = rawCustomerRows.map((c) => {
        const rawSchemes = c.schemes || [];
        const mappedSchemes: DrawerScheme[] = rawSchemes.map((s) => {
          const rawInsts = s.scheme_installments || [];
          const mappedInsts: DrawerInstallment[] = rawInsts.map((inst) => ({
            id: inst.id,
            scheme_id: inst.scheme_id,
            customer_id: inst.customer_id,
            installment_number: Number(inst.installment_number),
            calendar_month: inst.calendar_month,
            due_date: inst.due_date,
            status: inst.status === 'PAID' ? 'PAID' : 'PENDING',
            installment_amount: Number(inst.installment_amount) || 1000,
            paid_amount: Number(inst.paid_amount) || 0,
            paid_date: inst.paid_date || null,
          }));

          // Sort installments ascending by installment_number
          mappedInsts.sort((a, b) => a.installment_number - b.installment_number);

          return {
            id: s.id,
            customer_id: s.customer_id || c.id,
            scheme_code: s.scheme_code,
            slot_number: typeof s.slot_number === 'number' ? s.slot_number : (s.slot_number ? Number(s.slot_number) : null),
            status: s.status,
            monthly_installment_amount: Number(s.monthly_installment_amount) || 1000,
            total_installments: Number(s.total_installments) || 12,
            target_contribution: Number(s.target_contribution) || 12000,
            bonus_amount: Number(s.bonus_amount) || 1000,
            maturity_amount: Number(s.maturity_amount) || 13000,
            start_month: s.start_month,
            end_month: s.end_month,
            created_at: s.created_at,
            scheme_installments: mappedInsts,
          };
        });

        // Sort schemes by creation date descending
        mappedSchemes.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

        return {
          id: c.id,
          customer_code: c.customer_code,
          full_name: c.full_name,
          phone_number: c.phone_number,
          city: c.city,
          schemes: mappedSchemes,
        };
      });

      setSearchResults(customers);
    } catch (err: unknown) {
      console.error('Customer search error:', err);
    } finally {
      setIsSearching(false);
    }
  }, []);

  // Debounced search trigger
  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchQuery) {
        handleSearch(searchQuery);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [searchQuery, handleSearch]);

  // Active Customer Resolution
  const activeCustomerName = preselectedCustomer?.name || selectedCustomer?.full_name || '';
  const activeCustomerCode = preselectedCustomer?.id || selectedCustomer?.customer_code || '';
  const activeCustomerPhone = preselectedCustomer?.phone || selectedCustomer?.phone_number || '';
  const hasSelectedCustomer = Boolean(preselectedCustomer || selectedCustomer);

  // Re-fetch scheme and installment data from Supabase
  const reloadSchemeData = useCallback(async (schemeId: string) => {
    try {
      const supabase = getSupabaseBrowserClient();
      const { data, error } = await supabase
        .from('schemes')
        .select(`
          id,
          customer_id,
          scheme_code,
          slot_number,
          status,
          monthly_installment_amount,
          total_installments,
          target_contribution,
          bonus_amount,
          maturity_amount,
          start_month,
          end_month,
          created_at,
          scheme_installments (
            id,
            scheme_id,
            customer_id,
            installment_number,
            calendar_month,
            due_date,
            status,
            installment_amount,
            paid_amount,
            paid_date
          )
        `)
        .eq('id', schemeId)
        .single();

      if (error || !data) return null;

      const rawInsts = (data.scheme_installments || []) as RawInstallmentQueryRow[];
      const mappedInsts: DrawerInstallment[] = rawInsts.map((inst) => ({
        id: inst.id,
        scheme_id: inst.scheme_id,
        customer_id: inst.customer_id,
        installment_number: Number(inst.installment_number),
        calendar_month: inst.calendar_month,
        due_date: inst.due_date,
        status: inst.status === 'PAID' ? 'PAID' : 'PENDING',
        installment_amount: Number(inst.installment_amount) || 1000,
        paid_amount: Number(inst.paid_amount) || 0,
        paid_date: inst.paid_date || null,
      }));
      mappedInsts.sort((a, b) => a.installment_number - b.installment_number);

      const mappedScheme: DrawerScheme = {
        id: data.id,
        customer_id: data.customer_id,
        scheme_code: data.scheme_code,
        slot_number: typeof data.slot_number === 'number' ? data.slot_number : (data.slot_number ? Number(data.slot_number) : null),
        status: data.status,
        monthly_installment_amount: Number(data.monthly_installment_amount) || 1000,
        total_installments: Number(data.total_installments) || 12,
        target_contribution: Number(data.target_contribution) || 12000,
        bonus_amount: Number(data.bonus_amount) || 1000,
        maturity_amount: Number(data.maturity_amount) || 13000,
        start_month: data.start_month,
        end_month: data.end_month,
        created_at: data.created_at,
        scheme_installments: mappedInsts,
      };

      setSelectedScheme(mappedScheme);
      if (data.start_month) {
        setStagedStartMonth(data.start_month.slice(0, 7));
      }

      // Authoritatively identify the earliest unpaid installment
      const earliestUnpaid = mappedInsts.find((i) => i.status !== 'PAID');
      const resolvedInstallmentNum = earliestUnpaid
        ? earliestUnpaid.installment_number
        : (preselectedScheme?.currentInstallmentNumber || 1);

      setSelectedInstallmentNumber(resolvedInstallmentNum);

      // Requirement 12: Never automatically backdate actual payment date. Retain real transaction date.
      const todayStr = new Date().toISOString().split('T')[0];
      setPaymentDate(todayStr);

      const target = mappedInsts.find((i) => i.installment_number === resolvedInstallmentNum);
      if (target && target.calendar_month < currentMonthStr) {
        setHistoricalReason((prev) => prev || `Diwali scheme ${formatMonthYear(target.calendar_month)} historical payment`);
      } else {
        setHistoricalReason('');
      }

      // Sync customer schemes list if present
      setSelectedCustomer((prevCust) => {
        if (!prevCust) return prevCust;
        return {
          ...prevCust,
          schemes: prevCust.schemes.map((s) => (s.id === schemeId ? mappedScheme : s)),
        };
      });

      return mappedScheme;
    } catch (err) {
      console.error('Failed to reload scheme data:', err);
      return null;
    }
  }, [currentMonthStr, preselectedScheme]);

  // Load preselected scheme with full installments if provided as a prop
  useEffect(() => {
    if (!isOpen || !preselectedScheme?.id) return;
    const timer = setTimeout(() => {
      void reloadSchemeData(preselectedScheme.id);
    }, 0);
    return () => clearTimeout(timer);
  }, [isOpen, preselectedScheme?.id, reloadSchemeData]);

  // Active Scheme Resolution
  const activeSchemeId = preselectedScheme?.id || selectedScheme?.id || '';
  const activeSchemeCode = preselectedCustomer?.schemeName || selectedScheme?.scheme_code || 'RJ-SCH-2026';
  const activeSchemeStatus = selectedScheme?.status || 'ACTIVE';

  // Eligible schemes for selected customer
  const eligibleSchemes = useMemo(() => {
    if (!selectedCustomer) return [];
    return selectedCustomer.schemes.filter(
      (s) => s.status === 'ACTIVE' || s.status === 'COMPLETED'
    );
  }, [selectedCustomer]);

  // Installments for active scheme in database
  const activeSchemeInstallments: DrawerInstallment[] = useMemo(() => {
    if (selectedScheme) {
      return selectedScheme.scheme_installments;
    }
    return [];
  }, [selectedScheme]);

  // Financial Stats Calculation
  const paidMonths = useMemo(() => {
    if (selectedScheme) {
      return activeSchemeInstallments.filter((i) => i.status === 'PAID').length;
    }
    if (preselectedScheme) return preselectedScheme.paidMonths;
    return 0;
  }, [preselectedScheme, selectedScheme, activeSchemeInstallments]);

  const totalMonths = useMemo(() => {
    if (selectedScheme) return selectedScheme.total_installments;
    if (preselectedScheme) return preselectedScheme.totalMonths;
    return 12;
  }, [preselectedScheme, selectedScheme]);

  const paidAmount = useMemo(() => {
    if (selectedScheme) {
      return activeSchemeInstallments
        .filter((i) => i.status === 'PAID')
        .reduce((sum, i) => sum + (Number(i.paid_amount) || Number(i.installment_amount) || 1000), 0);
    }
    if (preselectedScheme) return preselectedScheme.paidAmount;
    return 0;
  }, [preselectedScheme, selectedScheme, activeSchemeInstallments]);

  const remainingAmount = useMemo(() => {
    if (selectedScheme) {
      return Math.max(0, (totalMonths * 1000) - paidAmount);
    }
    if (preselectedScheme) return preselectedScheme.remainingAmount;
    return 12000;
  }, [preselectedScheme, selectedScheme, totalMonths, paidAmount]);

  const bonusAmount = useMemo(() => {
    if (selectedScheme) return selectedScheme.bonus_amount;
    if (preselectedScheme) return preselectedScheme.bonusAmount;
    return 1000;
  }, [preselectedScheme, selectedScheme]);

  const eligibleValue = useMemo(() => {
    if (selectedScheme) return selectedScheme.maturity_amount;
    if (preselectedScheme) return preselectedScheme.eligibleValue;
    return 13000;
  }, [preselectedScheme, selectedScheme]);

  // Saved Starting Month (YYYY-MM)
  const savedStartMonth = useMemo(() => {
    if (!selectedScheme?.start_month) return '';
    return selectedScheme.start_month.slice(0, 7);
  }, [selectedScheme]);

  // Authorized Admin can edit start month ONLY when scheme has 0 payments & no other financial activity
  const canEditStartMonth = useMemo(() => {
    if (!selectedScheme) return false;
    if (paidMonths > 0 || paidAmount > 0) return false;
    return true;
  }, [selectedScheme, paidMonths, paidAmount]);

  // Is the start month currently staged with unsaved changes in the drawer?
  const isStartMonthStaged = useMemo(() => {
    if (!savedStartMonth || !stagedStartMonth) return false;
    return stagedStartMonth !== savedStartMonth;
  }, [savedStartMonth, stagedStartMonth]);

  // Dynamic 12-month preview installment schedule when start month is modified
  const previewInstallments = useMemo(() => {
    if (!isStartMonthStaged || !stagedStartMonth || !stagedStartMonth.includes('-')) {
      return [];
    }
    const [year, month] = stagedStartMonth.split('-').map(Number);
    const list: DrawerInstallment[] = [];
    for (let i = 0; i < 12; i++) {
      const calDate = new Date(year, month - 1 + i, 1);
      const yStr = calDate.getFullYear();
      const mStr = String(calDate.getMonth() + 1).padStart(2, '0');
      const calMonthStr = `${yStr}-${mStr}-01`;

      const lastDay = new Date(year, month + i, 0).getDate();
      const dueDateStr = `${yStr}-${mStr}-${String(lastDay).padStart(2, '0')}`;

      list.push({
        id: `preview-${i + 1}`,
        scheme_id: selectedScheme?.id || '',
        customer_id: selectedScheme?.customer_id || '',
        installment_number: i + 1,
        calendar_month: calMonthStr,
        due_date: dueDateStr,
        status: 'PENDING',
        installment_amount: 1000,
        paid_amount: 0,
        paid_date: null,
      });
    }
    return list;
  }, [isStartMonthStaged, stagedStartMonth, selectedScheme?.id, selectedScheme?.customer_id]);

  // Authoritative displayed installments (preview if unsaved start month changes, otherwise live database rows)
  const displayedInstallments = useMemo(() => {
    if (isStartMonthStaged && previewInstallments.length > 0) {
      return previewInstallments;
    }
    return activeSchemeInstallments;
  }, [isStartMonthStaged, previewInstallments, activeSchemeInstallments]);

  // Calculated 12th Month (Maturity end month)
  const calculatedEndMonth = useMemo(() => {
    const activeStart = stagedStartMonth || savedStartMonth;
    if (!activeStart || !activeStart.includes('-')) return '';
    const [year, month] = activeStart.split('-').map(Number);
    const endDate = new Date(year, month - 1 + 11, 1);
    const yStr = endDate.getFullYear();
    const mStr = String(endDate.getMonth() + 1).padStart(2, '0');
    return `${yStr}-${mStr}-01`;
  }, [stagedStartMonth, savedStartMonth]);

  // Max enrollment window (current month + 3 months)
  const maxPermissibleMonth = useMemo(() => {
    const d = new Date();
    d.setMonth(d.getMonth() + 3);
    const yr = d.getFullYear();
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    return `${yr}-${mo}`;
  }, []);

  // Save Starting Month to database via authorized RPC
  const handleSaveStartMonth = async () => {
    if (!selectedScheme || !stagedStartMonth || isSavingStartMonth) return;
    if (!canEditStartMonth) {
      setStartMonthSaveError('Starting month cannot be modified once payments have commenced.');
      return;
    }

    const [year, month] = stagedStartMonth.split('-').map(Number);
    const startDate = new Date(year, month - 1, 1);
    const endDate = new Date(year, month - 1 + 11, 1);
    const startStr = startDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
    const endStr = endDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });

    if (
      !window.confirm(
        `Save scheme ${activeSchemeCode} schedule as ${startStr} – ${endStr}?\n\nThis will update the database and realign all 12 installments with Installment #1 starting in ${startStr}.`
      )
    ) {
      return;
    }

    setIsSavingStartMonth(true);
    setStartMonthSaveError(null);
    setStartMonthSaveSuccess(null);

    try {
      const formattedDate = `${stagedStartMonth}-01`;
      const res = await adminUpdateSchemeStartMonth({
        p_scheme_id: selectedScheme.id,
        p_new_start_month: formattedDate,
      });

      if (res.error) {
        setStartMonthSaveError(res.error);
      } else {
        setStartMonthSaveSuccess(`Starting month updated to ${startStr} in database. 12 installments realigned.`);
        // Requirement 9: Refresh the scheme and installment data from Supabase before allowing a payment to be recorded
        const refreshed = await reloadSchemeData(selectedScheme.id);
        if (refreshed) {
          setSelectedInstallmentNumber(1);
          handleSelectInstallment(1);
        }
        if (onSchemeUpdated) {
          onSchemeUpdated(selectedScheme.id);
        }
      }
    } catch (err: unknown) {
      setStartMonthSaveError(err instanceof Error ? err.message : 'Failed to update starting month.');
    } finally {
      setIsSavingStartMonth(false);
    }
  };

  // Authoritative earliest unpaid installment across displayed installments
  const earliestUnpaidInstallment = useMemo(() => {
    return displayedInstallments.find((i) => i.status !== 'PAID') || null;
  }, [displayedInstallments]);

  // Eligibility Evaluation of Installments
  const pendingInstallments = useMemo(() => {
    return displayedInstallments.filter((i) => i.status === 'PENDING');
  }, [displayedInstallments]);

  const eligiblePendingInstallments = useMemo(() => {
    return displayedInstallments.filter(
      (i) => i.status === 'PENDING' && i.calendar_month <= currentMonthStr
    );
  }, [displayedInstallments, currentMonthStr]);

  const isAllInstallmentsPaid = Boolean(
    selectedScheme &&
    activeSchemeInstallments.length > 0 &&
    activeSchemeInstallments.every((i) => i.status === 'PAID')
  );

  const isNextInstallmentFutureMonth = Boolean(
    selectedScheme &&
    pendingInstallments.length > 0 &&
    eligiblePendingInstallments.length === 0
  );

  // In preselected scheme mode, fallback to caller's flag
  const isCurrentMonthPaid = Boolean(
    isAllInstallmentsPaid ||
    (selectedScheme
      ? !activeSchemeInstallments.some(
          (i) => i.calendar_month === currentMonthStr && i.status === 'PENDING'
        )
      : preselectedScheme?.isCurrentMonthPaid) ||
    isNextInstallmentFutureMonth
  );

  // Resolved Installment Number to Pay
  const activeInstallmentNumber = useMemo(() => {
    if (earliestUnpaidInstallment) {
      // Sequential payment rule: earlier installments must be settled first
      if (selectedInstallmentNumber !== null && selectedInstallmentNumber <= earliestUnpaidInstallment.installment_number) {
        return selectedInstallmentNumber;
      }
      return earliestUnpaidInstallment.installment_number;
    }
    if (selectedInstallmentNumber !== null) {
      return selectedInstallmentNumber;
    }
    if (preselectedScheme) {
      return preselectedScheme.currentInstallmentNumber;
    }
    if (eligiblePendingInstallments.length > 0) {
      return eligiblePendingInstallments[0].installment_number;
    }
    if (pendingInstallments.length > 0) {
      return pendingInstallments[0].installment_number;
    }
    return paidMonths + 1;
  }, [earliestUnpaidInstallment, selectedInstallmentNumber, preselectedScheme, eligiblePendingInstallments, pendingInstallments, paidMonths]);

  // Installment details for the selected installment
  const currentInstallmentObj = useMemo(() => {
    return displayedInstallments.find((i) => i.installment_number === activeInstallmentNumber);
  }, [displayedInstallments, activeInstallmentNumber]);

  const isSelectedHistorical = useMemo(() => {
    if (!currentInstallmentObj) return false;
    return currentInstallmentObj.calendar_month < currentMonthStr;
  }, [currentInstallmentObj, currentMonthStr]);

  const isSelectedInstallmentPayable = useMemo(() => {
    if (currentInstallmentObj) {
      const isPriorUnpaid = Boolean(
        earliestUnpaidInstallment &&
        currentInstallmentObj.installment_number > earliestUnpaidInstallment.installment_number
      );
      return (
        currentInstallmentObj.status === 'PENDING' &&
        currentInstallmentObj.calendar_month <= currentMonthStr &&
        !isPriorUnpaid
      );
    }
    return !isCurrentMonthPaid;
  }, [currentInstallmentObj, isCurrentMonthPaid, currentMonthStr, earliestUnpaidInstallment]);

  // Handler: Select installment and update corresponding date defaults
  const handleSelectInstallment = useCallback(
    (installmentNum: number | null) => {
      if (
        installmentNum !== null &&
        earliestUnpaidInstallment &&
        installmentNum > earliestUnpaidInstallment.installment_number
      ) {
        setErrorMessage(
          `Installment #${installmentNum} is locked. Prior Installment #${earliestUnpaidInstallment.installment_number} (${formatMonthYear(earliestUnpaidInstallment.calendar_month)}) must be paid first.`
        );
        return;
      }

      setSelectedInstallmentNumber(installmentNum);
      setErrorMessage(null);
      if (installmentNum === null) return;

      const inst = displayedInstallments.find((i) => i.installment_number === installmentNum);
      if (inst) {
        // Requirement 12: Never automatically backdate actual payment date. Retain real transaction date.
        const todayStr = new Date().toISOString().split('T')[0];
        setPaymentDate(todayStr);

        if (inst.calendar_month < currentMonthStr) {
          setHistoricalReason((prev) => prev || `Diwali scheme ${formatMonthYear(inst.calendar_month)} historical payment`);
        } else {
          setHistoricalReason('');
        }
      }
    },
    [displayedInstallments, currentMonthStr, earliestUnpaidInstallment]
  );

  const currentMonthDisplayName = useMemo(() => {
    if (currentInstallmentObj) {
      return `${formatMonthYear(currentInstallmentObj.calendar_month)} (Due: ${formatDate(currentInstallmentObj.due_date)})`;
    }
    if (preselectedScheme) {
      return preselectedScheme.currentMonthName;
    }
    return formatDate(new Date().toISOString());
  }, [currentInstallmentObj, preselectedScheme]);

  const progressPercent = Math.min(100, Math.round((paidMonths / (totalMonths || 12)) * 100));

  // Handler: Admin selects customer from search
  const handleSelectCustomer = (customer: DrawerCustomer) => {
    setSelectedCustomer(customer);
    setErrorMessage(null);
    setSuccessMessage(null);

    const eligible = customer.schemes.filter(
      (s) => s.status === 'ACTIVE' || s.status === 'COMPLETED'
    );

    if (eligible.length === 1) {
      // Single-scheme workflow: preserve smooth workflow by selecting the only eligible scheme
      handleSelectScheme(eligible[0]);
    } else {
      // Multiple schemes exist (or 0 eligible): do NOT silently default! Staff must explicitly choose.
      setSelectedScheme(null);
      setSelectedInstallmentNumber(null);
    }
  };

  // Handler: Admin selects a specific scheme
  const handleSelectScheme = (scheme: DrawerScheme) => {
    setSelectedScheme(scheme);
    if (scheme.start_month) {
      setStagedStartMonth(scheme.start_month.slice(0, 7));
    }
    setStartMonthSaveError(null);
    setStartMonthSaveSuccess(null);
    setErrorMessage(null);

    // Find earliest eligible pending installment
    const eligible = scheme.scheme_installments.filter(
      (i) => i.status === 'PENDING' && i.calendar_month <= currentMonthStr
    );

    if (eligible.length > 0) {
      handleSelectInstallment(eligible[0].installment_number);
    } else {
      handleSelectInstallment(null);
    }
  };

  // Reset Customer Selection
  const handleResetCustomer = () => {
    setSelectedCustomer(null);
    setSelectedScheme(null);
    setSelectedInstallmentNumber(null);
    setStagedStartMonth('');
    setStartMonthSaveError(null);
    setStartMonthSaveSuccess(null);
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  // Reset Scheme Selection (to choose another scheme for same customer)
  const handleResetScheme = () => {
    setSelectedScheme(null);
    setSelectedInstallmentNumber(null);
    setStagedStartMonth('');
    setStartMonthSaveError(null);
    setStartMonthSaveSuccess(null);
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  // Form Submission with Strict Validation
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    // 0. Starting Month Change Guard: Must explicitly save before recording payment
    if (isStartMonthStaged) {
      setErrorMessage(
        'You have unsaved changes to the Starting Month. Please click "Save Starting Month" above to commit the schedule to the database before recording payments.'
      );
      return;
    }

    // 1. Validate Customer
    const customerId = preselectedCustomer?.id || selectedCustomer?.id;
    if (!customerId) {
      setErrorMessage('Please select a customer first.');
      return;
    }

    // 2. Validate Scheme Selection
    if (!activeSchemeId) {
      setErrorMessage('Please select a target savings scheme.');
      return;
    }

    // 3. Validate Scheme Ownership & Status
    if (selectedCustomer && selectedScheme) {
      if (selectedScheme.customer_id !== selectedCustomer.id) {
        setErrorMessage('Validation error: Selected scheme does not belong to the selected customer.');
        return;
      }
      if (selectedScheme.status !== 'ACTIVE' && selectedScheme.status !== 'COMPLETED') {
        setErrorMessage(`Cannot record installment for scheme with status "${selectedScheme.status}".`);
        return;
      }
    }

    // 4. Validate Installment Selection
    if (!activeInstallmentNumber || activeInstallmentNumber < 1 || activeInstallmentNumber > 12) {
      setErrorMessage('Please select a valid installment number (1-12).');
      return;
    }

    // 5. Cross-validate installment with selected scheme
    const targetInst = activeSchemeInstallments.find(
      (i) => i.installment_number === activeInstallmentNumber
    );

    if (selectedScheme && targetInst) {
      if (targetInst.scheme_id !== selectedScheme.id) {
        setErrorMessage('Validation error: Installment does not belong to the selected scheme.');
        return;
      }

      if (targetInst.status === 'PAID') {
        setErrorMessage(`Installment #${activeInstallmentNumber} has already been paid.`);
        return;
      }

      if (earliestUnpaidInstallment && targetInst.installment_number > earliestUnpaidInstallment.installment_number) {
        setErrorMessage(
          `Installment #${targetInst.installment_number} cannot be paid before earlier Installment #${earliestUnpaidInstallment.installment_number} (${formatMonthYear(earliestUnpaidInstallment.calendar_month)}) is settled.`
        );
        return;
      }

      if (targetInst.calendar_month > currentMonthStr) {
        setErrorMessage(
          `Installment #${activeInstallmentNumber} for calendar month ${formatMonthYear(targetInst.calendar_month)} cannot be paid before that month begins.`
        );
        return;
      }
    } else if (!isSelectedInstallmentPayable) {
      setErrorMessage("Selected installment cannot be paid at this time.");
      return;
    }

    // Validate payment date
    const todayStr = new Date().toISOString().split('T')[0];
    if (paymentDate > todayStr) {
      setErrorMessage('Actual payment date cannot be in the future.');
      return;
    }

    const isHistorical = targetInst ? targetInst.calendar_month < currentMonthStr : isSelectedHistorical;
    if (isHistorical) {
      if (selectedScheme && paymentDate < selectedScheme.start_month) {
        setErrorMessage(
          `Actual payment date (${formatDate(paymentDate)}) cannot precede scheme start month (${formatDate(selectedScheme.start_month)}).`
        );
        return;
      }
      if (!historicalReason.trim() || historicalReason.trim().length < 5) {
        setErrorMessage('A historical reason (minimum 5 characters) is required for recording prior-month payments.');
        return;
      }
    }

    // 6. Execute Supabase RPC
    setIsSubmitting(true);
    setErrorMessage(null);

    const response = await recordInstallmentPayment({
      p_scheme_id: activeSchemeId,
      p_installment_number: activeInstallmentNumber,
      p_payment_method: selectedMethod,
      p_transaction_reference: transactionRef.trim() || `${selectedMethod}-COUNTER`,
      p_notes: notes.trim() || null,
      p_actual_payment_date: paymentDate || null,
      p_is_historical: isHistorical,
      p_historical_reason: isHistorical ? historicalReason.trim() : null,
    });

    setIsSubmitting(false);

    if (response.error) {
      setErrorMessage(response.error);
      return;
    }

    const receiptNum = response.data?.receipt_number || `RJ-RCP-${now.getFullYear()}-RECORDED`;
    setSuccessMessage(`Installment payment recorded successfully! Receipt #${receiptNum}`);

    if (onSuccess) {
      onSuccess(receiptNum);
    }

    setTimeout(() => {
      setSuccessMessage(null);
      onClose();
    }, 1200);
  };

  // Available Payment Methods
  const PAYMENT_METHODS: Array<{ id: PaymentMethod; label: string; icon: React.ElementType }> = [
    { id: 'CASH', label: 'Cash', icon: Banknote },
    { id: 'GPAY', label: 'GPay', icon: CreditCard },
    { id: 'PHONEPE', label: 'PhonePe', icon: Smartphone },
    { id: 'BANK_TRANSFER', label: 'Transfer', icon: Landmark },
    { id: 'UPI', label: 'UPI', icon: QrCode },
    { id: 'CARD', label: 'Card', icon: CreditCard },
    { id: 'OTHER', label: 'Other', icon: Layers },
  ];

  // Helper boolean to know if scheme selection is complete
  const isSchemeChosen = Boolean(preselectedScheme || selectedScheme);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Dark Translucent Backdrop */}
      <div
        className="fixed inset-0 bg-slate-950/50 backdrop-blur-2xs transition-opacity animate-in fade-in duration-200"
        onClick={onClose}
      />

      {/* Right-Side Slide-Over Drawer Shell */}
      <div className="relative w-full max-w-lg sm:w-[500px] bg-white h-full shadow-2xl z-10 flex flex-col justify-between overflow-hidden animate-in slide-in-from-right duration-300">
        
        {/* FIXED HEADER */}
        <div className="p-6 pb-4 border-b border-slate-200/80 bg-white shrink-0 flex items-start justify-between">
          <div>
            <h2 className="font-serif-luxury font-bold text-xl text-slate-900 tracking-tight">
              RECORD INSTALLMENT
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Record a verified monthly installment payment for a customer scheme.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* SCROLLABLE CONTENT AREA */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          
          {/* Feedback Alerts */}
          {successMessage && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span className="font-semibold">{successMessage}</span>
            </div>
          )}
          {errorMessage && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span className="font-semibold">{errorMessage}</span>
            </div>
          )}

          {/* STAGE 1: SEARCH CUSTOMER (If no customer pre-selected or selected) */}
          {!hasSelectedCustomer ? (
            <div className="space-y-4">
              <div className="text-xs font-bold text-slate-700 uppercase tracking-wider">
                SEARCH CUSTOMER
              </div>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-400">
                  <Search className="w-4 h-4" />
                </div>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by customer name, mobile number, customer code..."
                  className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                  autoFocus
                />
              </div>

              {/* Search Result States */}
              {isSearching ? (
                <div className="py-10 flex flex-col items-center justify-center text-slate-400 gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
                  <div className="text-xs">Searching live customer database...</div>
                </div>
              ) : !searchHasRun ? (
                <div className="py-10 text-center text-slate-400 bg-slate-50/60 rounded-2xl border border-dashed border-slate-200">
                  <UserCheck className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                  <div className="text-xs font-medium text-slate-600">Search for a customer</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Type customer name, phone, or code above.</div>
                </div>
              ) : searchResults.length === 0 ? (
                <div className="py-10 text-center text-slate-400 bg-slate-50/60 rounded-2xl border border-slate-200">
                  <AlertCircle className="w-7 h-7 text-amber-500 mx-auto mb-2" />
                  <div className="text-xs font-bold text-slate-700">No customer found</div>
                  <div className="text-[11px] text-slate-400 mt-0.5">Try searching with alternative spelling or mobile number.</div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    Select Customer ({searchResults.length})
                  </div>
                  {searchResults.map((cust) => {
                    const activeCount = cust.schemes.filter(
                      (s) => s.status === 'ACTIVE' || s.status === 'COMPLETED'
                    ).length;

                    return (
                      <button
                        key={cust.id}
                        type="button"
                        onClick={() => handleSelectCustomer(cust)}
                        className="w-full text-left p-3.5 rounded-xl border border-slate-200/80 bg-white hover:border-blue-500 hover:bg-blue-50/30 transition group flex items-start justify-between gap-3 cursor-pointer"
                      >
                        <div>
                          <div className="font-bold text-sm text-slate-900 group-hover:text-blue-900">
                            {cust.full_name}
                          </div>
                          <div className="text-xs text-slate-500 flex items-center gap-2 mt-0.5">
                            <span className="font-mono text-slate-600">{cust.customer_code}</span>
                            <span>•</span>
                            <span>{cust.phone_number}</span>
                            {cust.city && <span>• {cust.city}</span>}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          {activeCount > 1 ? (
                            <span className="inline-block px-2.5 py-1 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">
                              {activeCount} Schemes
                            </span>
                          ) : activeCount === 1 ? (
                            <span className="inline-block px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              1 Active Scheme
                            </span>
                          ) : (
                            <span className="inline-block px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200">
                              No Active Schemes
                            </span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : !isSchemeChosen ? (
            /* STAGE 2: MULTI-SCHEME SELECTION (Customer selected, but scheme not yet chosen) */
            <div className="space-y-4">
              
              {/* Selected Customer Header Banner */}
              <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-blue-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                    {activeCustomerName.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <h3 className="font-bold text-sm text-slate-900 truncate">
                      {activeCustomerName}
                    </h3>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                      <span className="font-mono font-medium">{activeCustomerCode}</span>
                      <span>•</span>
                      <span>{activeCustomerPhone}</span>
                    </div>
                  </div>
                </div>

                {!preselectedCustomer && (
                  <button
                    type="button"
                    onClick={handleResetCustomer}
                    className="text-xs font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Change</span>
                  </button>
                )}
              </div>

              {/* Explicit Scheme Selection List */}
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    SELECT SCHEME ({selectedCustomer?.schemes.length || 0})
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Choose which scheme to pay
                  </span>
                </div>

                {(!selectedCustomer?.schemes || selectedCustomer.schemes.length === 0) ? (
                  <div className="p-6 text-center bg-slate-50 rounded-2xl border border-dashed border-slate-200 text-slate-500 space-y-1">
                    <AlertCircle className="w-6 h-6 text-amber-500 mx-auto mb-1" />
                    <div className="text-xs font-bold text-slate-700">No schemes found</div>
                    <div className="text-[11px] text-slate-400">
                      This customer has not been enrolled in any savings scheme yet.
                    </div>
                  </div>
                ) : eligibleSchemes.length === 0 ? (
                  <div className="p-6 text-center bg-amber-50/60 rounded-2xl border border-amber-200 text-amber-900 space-y-1">
                    <AlertCircle className="w-6 h-6 text-amber-600 mx-auto mb-1" />
                    <div className="text-xs font-bold">No eligible open schemes</div>
                    <div className="text-[11px] text-amber-800">
                      All existing schemes for this customer are either matured, cancelled, or refunded.
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {selectedCustomer.schemes.map((s) => {
                      const isEligible = s.status === 'ACTIVE' || s.status === 'COMPLETED';
                      const schemePaidCount = s.scheme_installments.filter((i) => i.status === 'PAID').length;
                      const nextDue = s.scheme_installments.find((i) => i.status === 'PENDING');
                      const schemePaidAmount = s.scheme_installments
                        .filter((i) => i.status === 'PAID')
                        .reduce((sum, i) => sum + (Number(i.paid_amount) || Number(i.installment_amount) || 1000), 0);

                      return (
                        <div
                          key={s.id}
                          className={`p-4 rounded-2xl border transition-all ${
                            isEligible
                              ? 'bg-white border-slate-200 hover:border-blue-500 hover:shadow-sm'
                              : 'bg-slate-50/70 border-slate-200/60 opacity-60'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="flex items-center gap-2">
                                {s.slot_number != null && (
                                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-200">
                                    Slot #{s.slot_number}
                                  </span>
                                )}
                                <span className="font-mono font-bold text-sm text-slate-900">
                                  {s.scheme_code}
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                    s.status === 'ACTIVE'
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : s.status === 'COMPLETED'
                                      ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                      : 'bg-slate-100 text-slate-600 border border-slate-200'
                                  }`}
                                >
                                  {s.status}
                                </span>
                              </div>

                              <div className="text-xs text-slate-500 mt-1 flex items-center gap-2">
                                <span>{schemePaidCount} of {s.total_installments} Paid</span>
                                <span>•</span>
                                <span>{formatCurrency(schemePaidAmount)} / {formatCurrency(s.target_contribution)}</span>
                              </div>

                              {nextDue && (
                                <div className="text-[11px] text-blue-700 font-medium mt-1.5 flex items-center gap-1">
                                  <Calendar className="w-3 h-3" />
                                  <span>Next Due: #{nextDue.installment_number} ({formatMonthYear(nextDue.calendar_month)})</span>
                                </div>
                              )}
                            </div>

                            {isEligible ? (
                              <button
                                type="button"
                                onClick={() => handleSelectScheme(s)}
                                className="px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs transition flex items-center gap-1 cursor-pointer shrink-0"
                              >
                                <span>Select</span>
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <span className="text-[11px] font-semibold text-slate-400 italic">
                                Closed
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* STAGE 3: SCHEME SELECTED -> INSTALLMENTS & PAYMENT FORM */
            <div className="space-y-5">
              {/* Selected Customer & Scheme Header Summary */}
              <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200/80 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-blue-600 text-white font-bold text-xs flex items-center justify-center shrink-0">
                      {activeCustomerName.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-bold text-sm text-slate-900 truncate">
                        {activeCustomerName}
                      </h3>
                      <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                        <span className="font-mono font-medium">{activeCustomerCode}</span>
                        <span>•</span>
                        <span>{activeCustomerPhone}</span>
                      </div>
                    </div>
                  </div>

                  {!preselectedCustomer && (
                    <button
                      type="button"
                      onClick={handleResetCustomer}
                      className="text-xs font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Customer</span>
                    </button>
                  )}
                </div>

                {/* Scheme Identifier Line */}
                <div className="pt-2 border-t border-slate-200/60 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <span className="text-slate-500">Scheme:</span>
                    {selectedScheme?.slot_number != null && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-200">
                        Slot #{selectedScheme.slot_number}
                      </span>
                    )}
                    <span className="font-mono font-bold text-slate-900">{activeSchemeCode}</span>
                    <span className="px-2 py-0.2 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      {activeSchemeStatus}
                    </span>
                  </div>

                  {!preselectedScheme && selectedCustomer && selectedCustomer.schemes.length > 1 && (
                    <button
                      type="button"
                      onClick={handleResetScheme}
                      className="text-xs font-bold text-blue-600 hover:text-blue-800 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <ArrowLeft className="w-3 h-3" />
                      <span>Change Scheme</span>
                    </button>
                  )}
                </div>
              </div>

              {/* SCHEME PROGRESS BAR */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="uppercase text-[11px] text-slate-500 tracking-wider">
                    SCHEME PROGRESS
                  </span>
                  <span className="text-blue-900 font-bold">
                    {paidMonths} / {totalMonths} Months ({progressPercent}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-blue-600 rounded-full transition-all duration-500"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>

              {/* 4 Financial Summary Cards */}
              <div className="grid grid-cols-2 gap-3">
                <div className="bg-white rounded-xl p-3 border border-slate-200">
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Paid</span>
                  <span className="text-base font-bold font-serif-luxury text-slate-900 mt-0.5 block">
                    {formatCurrency(paidAmount)}
                  </span>
                </div>

                <div className="bg-white rounded-xl p-3 border border-slate-200">
                  <span className="text-[10px] text-slate-400 font-bold uppercase block">Remaining</span>
                  <span className="text-base font-bold font-serif-luxury text-slate-900 mt-0.5 block">
                    {formatCurrency(remainingAmount)}
                  </span>
                </div>

                <div className="bg-white rounded-xl p-3 border border-slate-200 relative">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] text-slate-400 font-bold uppercase block">Bonus</span>
                    <span className="text-[9px] font-bold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200">
                      Upon 12th
                    </span>
                  </div>
                  <span className="text-base font-bold font-serif-luxury text-amber-600 mt-0.5 block">
                    +{formatCurrency(bonusAmount)}
                  </span>
                </div>

                <div className="bg-blue-50/60 rounded-xl p-3 border border-blue-200/60">
                  <span className="text-[10px] text-blue-700 font-bold uppercase block">Matured Target</span>
                  <span className="text-base font-bold font-serif-luxury text-blue-950 mt-0.5 block">
                    {formatCurrency(eligibleValue)}
                  </span>
                </div>
              </div>

              {/* INSTALLMENT DISPLAY & SELECTION CARD */}
              <div className="bg-white rounded-2xl p-4 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <span className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-blue-600" />
                    INSTALLMENT SELECTION
                  </span>
                  <span className="text-xs font-bold font-mono text-slate-800">
                    Installment #{activeInstallmentNumber} of {totalMonths}
                  </span>
                </div>

                {/* State: All 12 Installments Fully Paid */}
                {isAllInstallmentsPaid ? (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      All 12 installments are completed for this scheme!
                    </div>
                    <div className="text-[11px] text-emerald-800">
                      This scheme enrollment is fully paid and ready for redemption.
                    </div>
                  </div>
                ) : isNextInstallmentFutureMonth ? (
                  /* State: Next Installment belongs to a future calendar month */
                  <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs space-y-1">
                    <div className="font-bold flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      Current calendar month&apos;s installment is already paid.
                    </div>
                    <div className="text-[11px] text-amber-800">
                      Installment #{pendingInstallments[0]?.installment_number} is scheduled for{' '}
                      <span className="font-bold">
                        {formatMonthYear(pendingInstallments[0]?.calendar_month)}
                      </span>
                      . It cannot be paid before that calendar month begins.
                    </div>
                  </div>
                ) : (
                  /* State: Eligible pending installment(s) available */
                  <div className="space-y-3 pt-1">
                    {/* Advisory Banner for Sequential Catch-up vs Option B */}
                    {earliestUnpaidInstallment &&
                      activeSchemeInstallments.some(
                        (i) => i.calendar_month === currentMonthStr && i.installment_number > earliestUnpaidInstallment.installment_number
                      ) && (
                        <div className="p-3 bg-amber-50/90 border border-amber-200 rounded-xl flex items-start gap-2.5 text-amber-900 text-xs">
                          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                          <div className="space-y-1">
                            <div className="font-semibold text-amber-900">
                              Sequential Installment Rule: Month #{earliestUnpaidInstallment.installment_number} ({formatMonthYear(earliestUnpaidInstallment.calendar_month)}) Must Be Recorded First
                            </div>
                            <div className="text-[11px] text-amber-800 leading-relaxed">
                              This customer is enrolled with a <strong>{formatMonthYear(selectedScheme?.start_month || earliestUnpaidInstallment.calendar_month)} start date</strong>.
                              Installment #{earliestUnpaidInstallment.installment_number} ({formatMonthYear(earliestUnpaidInstallment.calendar_month)}) must be recorded first.
                              Once earlier installments are settled, subsequent installments up to the current month can be recorded on the same date with separate receipts.
                              {paidMonths === 0 && (
                                <span className="block pt-1 font-medium text-amber-900">
                                  Tip: You can now adjust and save the Starting Month directly in this drawer above before recording their first payment!
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      )}

                    {/* STARTING MONTH SECTION (Immediately above "Select Installment to Record") */}
                    <div className="space-y-2 pb-3 border-b border-slate-100">
                      <div className="flex items-center justify-between">
                        <label className="text-[11px] font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                          <Calendar className="w-3.5 h-3.5 text-blue-600" />
                          Starting Month
                        </label>
                        {canEditStartMonth ? (
                          <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                            Configurable (0 Payments)
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200 flex items-center gap-1">
                            <Lock className="w-2.5 h-2.5" />
                            Locked ({paidMonths} Paid)
                          </span>
                        )}
                      </div>

                      {/* Month Picker / Display */}
                      <div className="space-y-2">
                        {canEditStartMonth ? (
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <input
                                type="month"
                                value={stagedStartMonth}
                                onChange={(e) => {
                                  setStagedStartMonth(e.target.value);
                                  setStartMonthSaveError(null);
                                  setStartMonthSaveSuccess(null);
                                }}
                                min="2026-10"
                                max={maxPermissibleMonth}
                                className="w-full px-3.5 py-2 text-xs font-bold text-slate-900 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                              />
                              {isStartMonthStaged && (
                                <button
                                  type="button"
                                  onClick={handleSaveStartMonth}
                                  disabled={isSavingStartMonth}
                                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shrink-0 shadow-xs transition flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                  {isSavingStartMonth ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      <span>Saving...</span>
                                    </>
                                  ) : (
                                    <>
                                      <Check className="w-3.5 h-3.5 stroke-[3]" />
                                      <span>Save Starting Month</span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>

                            {/* Quick select buttons */}
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {[
                                { value: '2026-10', label: 'Oct 2026' },
                                { value: '2026-11', label: 'Nov 2026' },
                                { value: '2026-12', label: 'Dec 2026' },
                                { value: '2027-01', label: 'Jan 2027' },
                              ].map((opt) => {
                                const isSelected = stagedStartMonth === opt.value;
                                return (
                                  <button
                                    key={opt.value}
                                    type="button"
                                    onClick={() => {
                                      setStagedStartMonth(opt.value);
                                      setStartMonthSaveError(null);
                                      setStartMonthSaveSuccess(null);
                                    }}
                                    className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold transition border cursor-pointer ${
                                      isSelected
                                        ? 'bg-blue-600 text-white border-blue-600 font-bold shadow-2xs'
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {isSelected ? `✓ ${opt.label}` : opt.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        ) : (
                          <div className="px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-800 flex items-center justify-between">
                            <span>{formatMonthYear(selectedScheme?.start_month || stagedStartMonth)}</span>
                            <span className="text-[10px] text-slate-400 font-normal">Locked (payments have commenced)</span>
                          </div>
                        )}

                        {/* Below it: Installment #1 — Selected Starting Month */}
                        <div className="text-xs text-slate-700 bg-slate-50/80 p-2.5 rounded-xl border border-slate-200/80 space-y-1">
                          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                            <span className="font-bold text-blue-900">
                              Installment #1 — {formatMonthYear(stagedStartMonth || selectedScheme?.start_month || '')}
                            </span>
                            <span className="text-[11px] font-mono text-slate-500">
                              Schedule: {formatMonthYear(stagedStartMonth || selectedScheme?.start_month || '')} – {formatMonthYear(calculatedEndMonth)} (12 Months)
                            </span>
                          </div>
                          {isStartMonthStaged ? (
                            <div className="text-[10px] font-medium text-amber-800 flex items-center gap-1 pt-0.5">
                              <AlertCircle className="w-3 h-3 text-amber-600 shrink-0" />
                              <span>Previewing schedule. Click &ldquo;Save Starting Month&rdquo; to commit changes to the database.</span>
                            </div>
                          ) : null}
                        </div>

                        {/* Feedback for Starting Month Save */}
                        {startMonthSaveSuccess && (
                          <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold flex items-center gap-1.5">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            <span>{startMonthSaveSuccess}</span>
                          </div>
                        )}
                        {startMonthSaveError && (
                          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-[11px] font-semibold flex items-center gap-1.5">
                            <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                            <span>{startMonthSaveError}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Installment Selector Dropdown (When multiple pending installments exist) */}
                    {displayedInstallments.length > 0 && (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          Select Installment to Record
                        </label>
                        <select
                          value={activeInstallmentNumber}
                          onChange={(e) => handleSelectInstallment(Number(e.target.value))}
                          className="w-full px-3.5 py-2 text-xs font-bold text-slate-900 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        >
                          {displayedInstallments.map((inst) => {
                            const isPaid = inst.status === 'PAID';
                            const isPriorUnpaid = Boolean(
                              earliestUnpaidInstallment && inst.installment_number > earliestUnpaidInstallment.installment_number
                            );
                            const isFuture = !isPaid && inst.calendar_month > currentMonthStr;
                            const isPayable = !isPaid && !isPriorUnpaid && !isFuture;

                            let statusSuffix = '(Due Now)';
                            if (isPaid) statusSuffix = '(✓ Paid)';
                            else if (isFuture) statusSuffix = '(Locked - Future Month)';
                            else if (isPriorUnpaid) statusSuffix = `(Locked - Pay Month #${earliestUnpaidInstallment?.installment_number} First)`;

                            return (
                              <option
                                key={inst.id}
                                value={inst.installment_number}
                                disabled={!isPayable}
                              >
                                Installment #{inst.installment_number} - {formatMonthYear(inst.calendar_month)}{' '}
                                {statusSuffix}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                    )}

                    {/* 12-Month Slot Visualization Grid */}
                    {displayedInstallments.length > 0 && (
                      <div className="pt-2">
                        <div className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1.5">
                          Scheme Installments Ledger (12 Months)
                        </div>
                        <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                          {displayedInstallments.map((inst) => {
                            const isPaid = inst.status === 'PAID';
                            const isSelected = inst.installment_number === activeInstallmentNumber;
                            const isPriorUnpaid = Boolean(
                              earliestUnpaidInstallment && inst.installment_number > earliestUnpaidInstallment.installment_number
                            );
                            const isFuture = !isPaid && inst.calendar_month > currentMonthStr;
                            const isPayable = !isPaid && !isPriorUnpaid && !isFuture;

                            return (
                              <button
                                key={inst.id}
                                type="button"
                                disabled={!isPayable}
                                onClick={() => handleSelectInstallment(inst.installment_number)}
                                className={`p-1.5 rounded-lg border text-center transition flex flex-col items-center justify-center gap-0.5 ${
                                  isSelected
                                    ? 'border-blue-600 bg-blue-50 text-blue-900 ring-2 ring-blue-600/20 font-bold'
                                    : isPaid
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                    : isPayable
                                    ? 'border-amber-300 bg-amber-50/70 text-amber-900 hover:border-amber-500 cursor-pointer'
                                    : 'border-slate-200 bg-slate-50 text-slate-400 cursor-not-allowed opacity-60'
                                }`}
                                title={`Installment #${inst.installment_number} - ${formatMonthYear(inst.calendar_month)} (${
                                  isPaid
                                    ? 'Paid'
                                    : isPriorUnpaid
                                    ? `Locked - Pay Month #${earliestUnpaidInstallment?.installment_number} First`
                                    : isFuture
                                    ? 'Future Month'
                                    : 'Due'
                                })`}
                              >
                                <span className="text-[10px] font-mono">#{inst.installment_number}</span>
                                {isPaid ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : isFuture || isPriorUnpaid ? (
                                  <Lock className="w-2.5 h-2.5 text-slate-400" />
                                ) : (
                                  <span className="text-[9px] font-bold text-amber-800">DUE</span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Installment Month & Actual Payment Date Breakdown */}
                    <div className="space-y-3 pt-2">
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-200/80 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-500">Installment Allocation:</span>
                          <span className="font-bold text-slate-900">
                            {currentInstallmentObj
                              ? `Month #${currentInstallmentObj.installment_number} (${formatMonthYear(currentInstallmentObj.calendar_month)})`
                              : currentMonthDisplayName}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-500">Installment Due Date:</span>
                          <span className="text-slate-700 font-mono">
                            {currentInstallmentObj ? formatDate(currentInstallmentObj.due_date) : '-'}
                          </span>
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-500">Entry System Time:</span>
                          <span className="text-slate-500 font-mono text-[11px]">
                            Today (Un-falsified Audit Log)
                          </span>
                        </div>
                      </div>

                      {/* Historical Payment Banner & Reason */}
                      {isSelectedHistorical && (
                        <div className="p-3 bg-amber-50/80 rounded-xl border border-amber-200/80 space-y-2">
                          <div className="flex items-center gap-1.5 text-amber-900 font-bold text-xs">
                            <Calendar className="w-3.5 h-3.5 text-amber-700" />
                            <span>Historical Prior-Month Payment</span>
                          </div>
                          <p className="text-[11px] text-amber-800 leading-relaxed">
                            This installment belongs to <strong>{currentInstallmentObj ? formatMonthYear(currentInstallmentObj.calendar_month) : 'prior month'}</strong>.
                            Recording this payment will allocate it to Month #{activeInstallmentNumber} without conflicting with November&apos;s monthly installment limit.
                          </p>
                          <div>
                            <label className="block text-[10px] font-bold text-amber-900 uppercase tracking-wider mb-1">
                              Historical Reason / Audit Note *
                            </label>
                            <input
                              type="text"
                              value={historicalReason}
                              onChange={(e) => setHistoricalReason(e.target.value)}
                              placeholder="e.g. Diwali scheme launch payment prior to system registration"
                              className="w-full px-3 py-1.5 bg-white border border-amber-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
                            />
                          </div>
                        </div>
                      )}

                      {/* Amount & Actual Payment Date Fields */}
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Amount (Fixed)
                          </label>
                          <input
                            type="text"
                            disabled
                            value="₹ 1,000"
                            className="w-full px-3.5 py-2 text-xs font-bold text-slate-900 rounded-xl border border-slate-200 bg-slate-100"
                          />
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Actual Payment Date *
                          </label>
                          <input
                            type="date"
                            value={paymentDate}
                            onChange={(e) => setPaymentDate(e.target.value)}
                            className="w-full px-3.5 py-2 text-xs font-semibold text-slate-900 rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* PAYMENT METHOD SELECTOR (7 Selectable Cards) */}
              {isSelectedInstallmentPayable && (
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider">
                    SELECT PAYMENT METHOD
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {PAYMENT_METHODS.map((m) => {
                      const Icon = m.icon;
                      const selected = selectedMethod === m.id;

                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setSelectedMethod(m.id)}
                          className={`p-2.5 rounded-xl border flex flex-col items-center justify-center gap-1 transition-all relative cursor-pointer ${
                            selected
                              ? 'border-blue-600 bg-blue-50/60 text-blue-900 ring-2 ring-blue-600/20 font-bold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          {selected && (
                            <div className="absolute top-1 right-1 w-3.5 h-3.5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                              <Check className="w-2.5 h-2.5 stroke-[3]" />
                            </div>
                          )}
                          <Icon className="w-4 h-4 text-slate-700" />
                          <span className="text-[11px]">{m.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TRANSACTION REFERENCE & NOTES */}
              {isSelectedInstallmentPayable && (
                <div className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Transaction Reference / Counter Receipt (Optional)
                    </label>
                    <input
                      type="text"
                      value={transactionRef}
                      onChange={(e) => setTransactionRef(e.target.value)}
                      placeholder="e.g. UPI/491028301920 or Counter Slip"
                      className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Internal Notes (Optional)
                    </label>
                    <input
                      type="text"
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      placeholder="Optional staff payment remarks..."
                      className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                    />
                  </div>
                </div>
              )}

            </div>
          )}
        </div>

        {/* FIXED FOOTER ACTIONS */}
        <div className="p-6 border-t border-slate-200/80 flex items-center justify-end gap-3 bg-slate-50/80 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          
          {hasSelectedCustomer && isSchemeChosen && (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={
                isSubmitting ||
                isStartMonthStaged ||
                !isSelectedInstallmentPayable ||
                !activeSchemeId ||
                !activeInstallmentNumber
              }
              className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white text-xs font-bold shadow-xs transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-white" />
                  <span>Recording...</span>
                </>
              ) : isStartMonthStaged ? (
                <>
                  <AlertCircle className="w-4 h-4" />
                  <span>Save Starting Month First</span>
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" />
                  <span>Record Installment</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
