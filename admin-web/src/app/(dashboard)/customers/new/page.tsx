'use client';

/**
 * RAMYAS JEWELLER - Add Customer & Scheme Enrollment Form
 * Matches Mockup Design #2.
 */

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  User,
  ShieldCheck,
  CreditCard,
  FileText,
  Gem,
  CheckCircle2,
  AlertCircle,
  Users
} from 'lucide-react';
import { createCustomerWithScheme, linkCustomerFamilyProfiles } from '@/lib/supabase/rpc';
import { getSupabaseBrowserClient } from '@/lib/supabase/client';

interface SuccessEnrollmentData {
  customerId: string;
  customerCode: string;
  schemeCode: string;
  familyLinked?: boolean;
  familyLinkError?: string | null;
}

interface ExistingProfileSummary {
  id: string;
  full_name: string;
  customer_code: string;
}

export default function NewCustomerPage() {

  // Form State
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [altPhone, setAltPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('Dindigul');
  const [pincode, setPincode] = useState('624001');
  const [nomineeName, setNomineeName] = useState('');
  const [nomineeRelationship, setNomineeRelationship] = useState('Spouse');
  const [notes, setNotes] = useState('');

  const [existingProfilesWithPhone, setExistingProfilesWithPhone] = useState<ExistingProfileSummary[]>([]);
  const [linkFamilyMember, setLinkFamilyMember] = useState(false);
  const [selectedFamilyCustomerId, setSelectedFamilyCustomerId] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successData, setSuccessData] = useState<SuccessEnrollmentData | null>(null);

  // Check for existing customer profiles when a 10-digit phone is entered
  useEffect(() => {
    let isCurrent = true;
    const clean = phoneNumber.replace(/\D/g, '');
    if (clean.length === 10) {
      const supabase = getSupabaseBrowserClient();
      (async () => {
        try {
          const { data } = await supabase
            .from('customers')
            .select('id, full_name, customer_code')
            .eq('phone_number', clean);
          if (isCurrent && data) {
            setExistingProfilesWithPhone(data);
            if (data.length > 0) {
              setSelectedFamilyCustomerId((prev) => (prev ? prev : data[0].id));
            }
          }
        } catch {
          // ignore transient lookup error
        }
      })();
    } else {
      Promise.resolve().then(() => {
        if (isCurrent) {
          setExistingProfilesWithPhone([]);
          setLinkFamilyMember(false);
          setSelectedFamilyCustomerId('');
        }
      });
    }
    return () => {
      isCurrent = false;
    };
  }, [phoneNumber]);

  // Helper to resolve current calendar month in Asia/Kolkata
  const getKolkataCurrentMonth = (): string => {
    try {
      const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
      });
      return formatter.format(new Date()); // e.g. "2026-11"
    } catch {
      const now = new Date();
      const yr = now.getFullYear();
      const mo = String(now.getMonth() + 1).padStart(2, '0');
      return `${yr}-${mo}`;
    }
  };

  // Scheme Start Month Selection (Defaults to current calendar month in Asia/Kolkata)
  const [schemeStartMonth, setSchemeStartMonth] = useState<string>(getKolkataCurrentMonth);

  // Scheme Calculations
  const todayDate = useMemo(() => new Date(), []);
  const joiningDateFormatted = todayDate.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const {
    startMonthFormatted,
    endMonthFormatted,
    scheduleRangeFormatted,
    firstDueDateFormatted,
    maturityDateFormatted,
    scheduleMonths,
  } = useMemo(() => {
    if (!schemeStartMonth || !schemeStartMonth.includes('-')) {
      return {
        startMonthFormatted: '—',
        endMonthFormatted: '—',
        scheduleRangeFormatted: '—',
        firstDueDateFormatted: '—',
        maturityDateFormatted: '—',
        scheduleMonths: [],
      };
    }
    const [year, month] = schemeStartMonth.split('-').map(Number);
    const startDate = new Date(year, month - 1, 1);
    const firstDue = new Date(year, month, 0); // Last day of first month
    const endDate = new Date(year, month - 1 + 11, 1); // 12th installment month
    const maturityDate = new Date(year, month - 1 + 12, 1); // Completion / maturity month

    const startLabel = startDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
    const endLabel = endDate.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });

    const months: Array<{ installmentNumber: number; label: string }> = [];
    for (let i = 0; i < 12; i++) {
      const d = new Date(year, month - 1 + i, 1);
      months.push({
        installmentNumber: i + 1,
        label: d.toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }),
      });
    }

    return {
      startMonthFormatted: startLabel,
      endMonthFormatted: endLabel,
      scheduleRangeFormatted: `${startLabel} – ${endLabel}`,
      firstDueDateFormatted: firstDue.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      }),
      maturityDateFormatted: maturityDate.toLocaleDateString('en-IN', {
        month: 'long',
        year: 'numeric',
      }),
      scheduleMonths: months,
    };
  }, [schemeStartMonth]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    // Validation
    const cleanPhone = phoneNumber.replace(/\D/g, '');
    if (!fullName.trim()) {
      setErrorMessage('Full name is required.');
      return;
    }

    if (cleanPhone.length !== 10) {
      setErrorMessage('Please enter a valid 10-digit mobile number.');
      return;
    }

    setIsSubmitting(true);

    try {
      const startMonthStr = `${schemeStartMonth}-01`;

      // 1. Separate Customer Registration: creates independent customer profile and scheme only
      const { data, error, rawError } = await createCustomerWithScheme({
        p_full_name: fullName.trim(),
        p_phone_number: cleanPhone,
        p_address: address.trim() || null,
        p_city: city.trim() || 'Dindigul',
        p_pincode: pincode.trim() || null,
        p_alternate_phone: altPhone.replace(/\D/g, '') || null,
        p_nominee_name: nomineeName.trim() || null,
        p_nominee_relationship: nomineeRelationship || null,
        p_notes: notes.trim() || null,
        p_enroll_scheme: true,
        p_start_month: startMonthStr,
        p_link_family_customer_id: null, // Registration alone never links profiles
      });

      if (error || !data) {
        console.error('Customer registration error:', {
          message: error,
          code: rawError?.code,
          details: rawError?.details,
          hint: rawError?.hint,
        });

        if (error?.toLowerCase().includes('already registered to an administrator')) {
          throw new Error('This mobile number is already registered to an administrator.');
        }
        if (error?.toLowerCase().includes('unauthorized') || error?.toLowerCase().includes('registered administrators')) {
          throw new Error('Unauthorized: Only registered administrators can create customers.');
        }

        throw new Error(error || 'Failed to register customer.');
      }

      // 2. Separate Explicit Admin-Authorized Family Linking Workflow
      let familyLinked = false;
      let familyLinkError: string | null = null;

      if (linkFamilyMember && selectedFamilyCustomerId) {
        try {
          const { data: linkData, error: linkErr } = await linkCustomerFamilyProfiles({
            p_customer_id_1: data.customer_id,
            p_customer_id_2: selectedFamilyCustomerId,
            p_relationship: 'FAMILY_MEMBER',
            p_notes: 'Showroom in-person consent verified by administrator during registration workflow.',
            p_consent_confirmed: true,
          });

          if (linkErr || (linkData && !linkData.success)) {
            familyLinkError = linkErr || 'Failed to establish verified family link.';
          } else {
            familyLinked = true;
          }
        } catch (linkEx: unknown) {
          familyLinkError = linkEx instanceof Error ? linkEx.message : 'Family linking workflow error.';
        }
      }

      setSuccessData({
        customerId: data.customer_id,
        customerCode: data.customer_code,
        schemeCode: data.scheme_code || 'RJ-SCH-ACTIVE',
        familyLinked,
        familyLinkError,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to register customer.';
      setErrorMessage(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (successData) {
    return (
      <div className="max-w-2xl mx-auto py-12">
        <div className="luxury-card p-8 sm:p-10 text-center shadow-lg bg-white">
          <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-6">
            <CheckCircle2 className="w-10 h-10" />
          </div>

          <h2 className="text-2xl sm:text-3xl font-bold font-serif-luxury text-slate-900">
            Customer Successfully Enrolled!
          </h2>
          <p className="text-sm text-slate-500 mt-2">
            The customer profile and 12-month savings scheme have been atomically created.
          </p>

          {/* Partial Success / Family Linking Status Banners */}
          {successData.familyLinkError && (
            <div className="mt-4 p-4 rounded-xl bg-amber-50 border border-amber-200 text-left">
              <div className="flex items-center gap-2 text-amber-800 font-semibold text-xs">
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
                <span>Notice: Customer created, but family linking requires manual completion</span>
              </div>
              <p className="text-xs text-amber-700 mt-1">
                Customer was registered as <span className="font-mono font-bold">{successData.customerCode}</span>, but linking to the existing family profile failed ({successData.familyLinkError}). The customer record is safe and was not duplicated. You can link profiles manually in Customer Details.
              </p>
            </div>
          )}

          {successData.familyLinked && (
            <div className="mt-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium text-left flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Family member profiles successfully linked for shared customer app access.</span>
            </div>
          )}

          <div className="my-8 p-5 rounded-2xl bg-slate-50 border border-slate-200 text-left space-y-3">
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Customer Name:</span>
              <span className="font-bold text-slate-900">{fullName}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Customer Code:</span>
              <span className="font-mono font-bold text-blue-600">{successData.customerCode}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Scheme Code:</span>
              <span className="font-mono font-bold text-amber-600">{successData.schemeCode}</span>
            </div>
            <div className="flex justify-between text-xs">
              <span className="text-slate-500">Maturity Value:</span>
              <span className="font-bold text-emerald-700">₹13,000 (with ₹1,000 bonus)</span>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href={`/customers/${successData.customerId}`}
              className="px-6 py-3 rounded-xl royal-button text-xs font-semibold text-center"
            >
              Open Customer Passbook
            </Link>
            <button
              onClick={() => {
                setSuccessData(null);
                setFullName('');
                setPhoneNumber('');
                setAltPhone('');
                setAddress('');
                setNomineeName('');
                setNotes('');
                setLinkFamilyMember(false);
                setSelectedFamilyCustomerId('');
              }}
              className="px-6 py-3 rounded-xl bg-slate-100 text-slate-700 hover:bg-slate-200 text-xs font-semibold text-center"
            >
              Add Another Customer
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Breadcrumb Back Link */}
      <div>
        <Link
          href="/customers"
          className="inline-flex items-center gap-2 text-xs font-bold text-blue-600 hover:text-blue-800 hover:gap-3 transition-all"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Customers</span>
        </Link>
        <h1 className="text-2xl sm:text-3xl font-bold font-serif-luxury text-slate-900 mt-2">
          Add New Customer
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 mt-1">
          Register a customer for the 12-Month Jewellery Savings Scheme.
        </p>
      </div>

      {errorMessage && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm flex items-center gap-3">
          <AlertCircle className="w-5 h-5 text-rose-600 shrink-0" />
          <div>{errorMessage}</div>
        </div>
      )}

      {/* Main Two-Column Layout (Form on Left, Sticky Summary on Right) */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        
        {/* LEFT 2 COLUMNS: Form Inputs */}
        <div className="lg:col-span-2 space-y-6">
          
          {/* SECTION 1: Customer Information */}
          <div className="luxury-card p-6 sm:p-7 shadow-xs">
            <div className="flex items-center gap-2.5 pb-4 mb-6 border-b border-slate-100">
              <div className="p-2 rounded-lg bg-blue-50 text-blue-600">
                <User className="w-4 h-4" />
              </div>
              <h2 className="font-bold font-serif-luxury text-slate-900 text-base">
                Customer Information
              </h2>
            </div>

            <div className="space-y-4">
              {/* Full Name */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Full Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Enter customer full name"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                />
              </div>

              {/* Mobile & Alt Mobile */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                    Mobile Number <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-xs text-slate-400 font-medium">
                      +91
                    </span>
                    <input
                      type="tel"
                      required
                      maxLength={10}
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                      placeholder="98765 43210"
                      className="w-full pl-12 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                    />
                  </div>

                  {/* Shared Number Warning & Family Linking Banner */}
                  {existingProfilesWithPhone.length > 0 && (
                    <div className="mt-2.5 p-3.5 rounded-xl bg-amber-50/95 border border-amber-200 text-xs text-amber-900 flex items-start gap-2.5 animate-in fade-in duration-150">
                      <Users className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <div className="flex-1">
                        <div className="font-bold text-amber-900">
                          Shared Number Warning: Mobile is already assigned to {existingProfilesWithPhone.length} customer{existingProfilesWithPhone.length > 1 ? 's' : ''}:
                        </div>
                        <ul className="mt-1.5 list-disc list-inside space-y-0.5 text-amber-800 font-medium">
                          {existingProfilesWithPhone.map((p) => (
                            <li key={p.id}>
                              <span className="font-bold">{p.full_name}</span> ({p.customer_code})
                            </li>
                          ))}
                        </ul>

                        <div className="mt-3 pt-2.5 border-t border-amber-200/80">
                          <label className="flex items-start gap-2.5 cursor-pointer font-semibold text-amber-950">
                            <input
                              type="checkbox"
                              checked={linkFamilyMember}
                              onChange={(e) => {
                                setLinkFamilyMember(e.target.checked);
                                if (e.target.checked && !selectedFamilyCustomerId && existingProfilesWithPhone.length > 0) {
                                  setSelectedFamilyCustomerId(existingProfilesWithPhone[0].id);
                                }
                              }}
                              className="w-4 h-4 mt-0.5 rounded border-amber-300 text-amber-700 focus:ring-amber-500 cursor-pointer shrink-0"
                            />
                            <div>
                              <span>Link as verified family member</span>
                              <p className="text-[11px] font-normal text-amber-800 mt-0.5">
                                I confirm in-person showroom consent has been obtained from both customer profile holders to authorize shared access.
                              </p>
                            </div>
                          </label>

                          {linkFamilyMember && existingProfilesWithPhone.length > 1 && (
                            <div className="mt-2.5 pl-6">
                              <label className="block text-[11px] font-medium text-amber-900 mb-1">
                                Select family member to link with:
                              </label>
                              <select
                                value={selectedFamilyCustomerId}
                                onChange={(e) => setSelectedFamilyCustomerId(e.target.value)}
                                className="w-full px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-amber-500"
                              >
                                {existingProfilesWithPhone.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.full_name} ({p.customer_code})
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}

                          <div className="mt-2.5 text-[11px] text-amber-800 leading-relaxed bg-amber-100/70 p-2 rounded-lg border border-amber-200/60">
                            <span className="font-semibold">Security Policy:</span> Linking enables explicit, showroom-verified family profile switching in the customer app. If unlinked, accounts sharing a mobile number remain completely isolated and cannot access each other&apos;s profiles.
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                    Alt Mobile (Optional)
                  </label>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center text-xs text-slate-400 font-medium">
                      +91
                    </span>
                    <input
                      type="tel"
                      maxLength={10}
                      value={altPhone}
                      onChange={(e) => setAltPhone(e.target.value)}
                      placeholder="Alternative number"
                      className="w-full pl-12 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                    />
                  </div>
                </div>
              </div>

              {/* Residential Address */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Residential Address
                </label>
                <textarea
                  rows={2}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Street name, house number, area"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                />
              </div>

              {/* City & Pincode */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                    City / Town
                  </label>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Coimbatore"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                    Pincode
                  </label>
                  <input
                    type="text"
                    maxLength={6}
                    value={pincode}
                    onChange={(e) => setPincode(e.target.value)}
                    placeholder="641001"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* SECTION 2: Scheme Information (Read-Only Gold Standard Plan) */}
          <div className="luxury-card p-6 sm:p-7 shadow-xs">
            <div className="flex items-center justify-between pb-4 mb-6 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="p-2 rounded-lg bg-amber-50 text-amber-600">
                  <CreditCard className="w-4 h-4" />
                </div>
                <h2 className="font-bold font-serif-luxury text-slate-900 text-base">
                  Savings Scheme Configuration
                </h2>
              </div>
              <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                Scheme Status: Active
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Scheme Name
                </label>
                <input
                  type="text"
                  disabled
                  value="Diwali Savings Scheme"
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-semibold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Monthly Installment
                </label>
                <input
                  type="text"
                  disabled
                  value="₹1,000.00 / month"
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-bold font-mono text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Total Installments
                </label>
                <input
                  type="text"
                  disabled
                  value="12 Monthly Installments"
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-semibold text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Shop Completion Bonus
                </label>
                <input
                  type="text"
                  disabled
                  value="₹1,000.00 (On 12th payment)"
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-bold font-mono text-amber-700"
                />
              </div>

              <div className="sm:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="joiningMonth" className="block text-xs font-semibold text-slate-700 uppercase tracking-wider">
                    Scheme Joining Month <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[11px] font-mono font-bold text-blue-700 bg-blue-50 px-2.5 py-0.5 rounded-full border border-blue-200">
                    Schedule: {scheduleRangeFormatted} (12 Installments)
                  </span>
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="joiningMonth"
                    type="month"
                    required
                    value={schemeStartMonth}
                    onChange={(e) => setSchemeStartMonth(e.target.value)}
                    className="flex-1 px-3.5 py-2.5 bg-white border border-blue-200 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 shadow-2xs cursor-pointer"
                  />

                  {/* Quick-Select Common Scheme Months */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 sm:pt-0">
                    {[
                      { value: '2026-10', label: 'Oct 2026' },
                      { value: '2026-11', label: 'Nov 2026' },
                      { value: '2026-12', label: 'Dec 2026' },
                      { value: '2027-01', label: 'Jan 2027' },
                    ].map((m) => (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => setSchemeStartMonth(m.value)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer border ${
                          schemeStartMonth === m.value
                            ? 'bg-blue-600 text-white border-blue-600 shadow-2xs'
                            : 'bg-slate-50 text-slate-600 hover:bg-slate-100 border-slate-200'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <p className="text-[11px] text-slate-500 mt-1.5">
                  The savings schedule automatically generates 12 consecutive months starting from <strong>{startMonthFormatted}</strong> (Installment #1) through <strong>{endMonthFormatted}</strong> (Installment #12).
                </p>

                {/* 12-Month Schedule Visual Preview */}
                <div className="mt-3 p-3 bg-slate-50/80 rounded-xl border border-slate-200">
                  <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2 flex items-center justify-between">
                    <span>Generated 12-Month Installment Sequence</span>
                    <span className="text-emerald-700 font-mono">₹1,000 / month • ₹12,000 total + ₹1,000 bonus</span>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-1.5">
                    {scheduleMonths.map((m) => (
                      <div
                        key={m.installmentNumber}
                        className="px-2 py-1 rounded-lg bg-white border border-slate-200/80 text-center shadow-2xs"
                      >
                        <div className="text-[9px] font-bold text-slate-400 font-mono">#{m.installmentNumber}</div>
                        <div className="text-[11px] font-semibold text-slate-800 truncate">{m.label}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Registration Date
                </label>
                <input
                  type="text"
                  disabled
                  value={joiningDateFormatted}
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm text-slate-700"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  First Installment Due Date
                </label>
                <input
                  type="text"
                  disabled
                  value={firstDueDateFormatted}
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-medium text-slate-800"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                  Scheme Maturity
                </label>
                <input
                  type="text"
                  disabled
                  value={maturityDateFormatted}
                  className="w-full px-3.5 py-2.5 bg-slate-100 border border-slate-200 rounded-xl text-sm font-medium text-slate-800"
                />
              </div>
            </div>
          </div>

          {/* SECTION 3: Additional & Nominee Details */}
          <div className="luxury-card p-6 sm:p-7 shadow-xs">
            <div className="flex items-center gap-2.5 pb-4 mb-6 border-b border-slate-100">
              <div className="p-2 rounded-lg bg-slate-100 text-slate-600">
                <FileText className="w-4 h-4" />
              </div>
              <h2 className="font-bold font-serif-luxury text-slate-900 text-base">
                Nominee & Remarks
              </h2>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                    Nominee Name
                  </label>
                  <input
                    type="text"
                    value={nomineeName}
                    onChange={(e) => setNomineeName(e.target.value)}
                    placeholder="Full name of nominee"
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                    Relationship
                  </label>
                  <select
                    value={nomineeRelationship}
                    onChange={(e) => setNomineeRelationship(e.target.value)}
                    className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                  >
                    <option value="Spouse">Spouse</option>
                    <option value="Child">Child (Son / Daughter)</option>
                    <option value="Parent">Parent (Father / Mother)</option>
                    <option value="Sibling">Sibling (Brother / Sister)</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-1.5">
                  Remarks / Special Notes
                </label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Special instructions, preferences, or referral notes"
                  className="w-full px-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition"
                />
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT 1 COLUMN: Sticky Registration Summary Sidebar (Mockup #2) */}
        <div className="space-y-6">
          <div className="luxury-card p-6 shadow-sm sticky top-24">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
              <h3 className="font-bold font-serif-luxury text-slate-900 text-base flex items-center gap-2">
                <Gem className="w-4 h-4 text-blue-600" />
                <span>Registration Summary</span>
              </h3>
            </div>

            <div className="space-y-3.5 text-xs text-slate-600">
              <div className="flex justify-between pb-2 border-b border-slate-100">
                <span>Customer:</span>
                <span className="font-bold text-slate-900">{fullName || '—'}</span>
              </div>
              <div className="flex justify-between pb-2 border-b border-slate-100">
                <span>Scheme Plan:</span>
                <span className="font-semibold text-slate-800">12-Month Gold Savings</span>
              </div>
              <div className="flex justify-between pb-2 border-b border-slate-100">
                <span>Monthly Installment:</span>
                <span className="font-mono font-bold text-slate-900">₹1,000</span>
              </div>
              <div className="flex justify-between pb-2 border-b border-slate-100">
                <span>Total Customer Contribution:</span>
                <span className="font-mono font-bold text-slate-900">₹12,000</span>
              </div>
              <div className="flex justify-between pb-2 border-b border-slate-100">
                <span>Shop Completion Bonus:</span>
                <span className="font-mono font-bold text-amber-600">+₹1,000</span>
              </div>
              <div className="flex justify-between pt-1 text-sm font-bold text-slate-900">
                <span>Expected Maturity:</span>
                <span className="text-blue-700">{maturityDateFormatted}</span>
              </div>
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200/60 text-center">
                <div className="text-[11px] text-blue-700 font-semibold uppercase tracking-wider">Total Maturity Value</div>
                <div className="text-xl font-bold font-mono text-blue-900 mt-0.5">₹13,000.00</div>
              </div>
            </div>

            <div className="mt-6 space-y-3">
              <button
                type="submit"
                disabled={isSubmitting}
                className="w-full py-3.5 px-4 rounded-xl royal-button font-bold text-xs flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {isSubmitting ? (
                  <span>Saving & Enrolling...</span>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>Save Customer Profile</span>
                  </>
                )}
              </button>

              <Link
                href="/customers"
                className="block text-center text-xs font-semibold text-slate-500 hover:text-slate-800 py-2 transition"
              >
                Cancel & Return
              </Link>
            </div>

            <div className="mt-5 p-3 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-500 flex items-start gap-2 leading-relaxed">
              <div className="w-1.5 h-1.5 rounded-full bg-blue-600 mt-1.5 shrink-0" />
              <div>
                Saving creates the customer profile, schedules all 12 installment slots, and initializes the completion bonus ledger.
              </div>
            </div>
          </div>
        </div>

      </form>
    </div>
  );
}
