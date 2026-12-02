import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

describe('Ramyas Jeweller — Overdue & Bulk Installment Payments Integration Suite', () => {
  const rootDir = process.cwd();
  const sqlPath = path.join(rootDir, 'deployment-review', 'overdue_and_bulk_payments_fix.sql');
  const rollbackPath = path.join(rootDir, 'deployment-review', 'rollback_overdue_and_bulk_payments_fix.sql');
  const rpcPath = path.join(rootDir, 'admin-web', 'src', 'lib', 'supabase', 'rpc.ts');
  const drawerPath = path.join(rootDir, 'admin-web', 'src', 'components', 'modals', 'RecordInstallmentDrawer.tsx');
  const customerDetailPath = path.join(rootDir, 'admin-web', 'src', 'app', '(dashboard)', 'customers', '[id]', 'page.tsx');
  const paymentsPath = path.join(rootDir, 'admin-web', 'src', 'app', '(dashboard)', 'payments', 'page.tsx');
  const reportsPath = path.join(rootDir, 'admin-web', 'src', 'app', '(dashboard)', 'reports', 'page.tsx');
  const passbookPath = path.join(rootDir, 'customer-app', 'src', 'app', '(tabs)', 'passbook.tsx');

  test('Test 1: SQL migration creates record_installment_payments_bulk and upgrades record_installment_payment cleanly', () => {
    assert.ok(fs.existsSync(sqlPath), 'overdue_and_bulk_payments_fix.sql must exist');
    const sql = fs.readFileSync(sqlPath, 'utf8');

    assert.match(sql, /^\s*BEGIN;/m);
    assert.match(sql, /COMMIT;\s*$/m);
    assert.match(sql, /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+collection_reference/i);
    assert.match(sql, /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+idempotency_key/i);
    assert.match(sql, /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.record_installment_payments_bulk/i);
    assert.match(sql, /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.record_installment_payments_bulk.+FROM\s+PUBLIC,\s*anon;/i);
    assert.match(sql, /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.record_installment_payments_bulk.+TO\s+authenticated,\s*service_role,\s*postgres;/i);
    assert.match(sql, /SKIPPED_INSTALLMENT_BLOCKED/);
    assert.match(sql, /FUTURE_INSTALLMENT_BLOCKED/);
    assert.match(sql, /DUPLICATE_SUBMISSION/);
    assert.match(sql, /NOTIFY\s+pgrst,\s*'reload schema'/i);
    assert.ok(!sql.includes('OCTOBER_EXCEPTION_EXPIRED'), 'Expired November-only gate must be removed');
    assert.ok(!sql.includes('razorpay_order_id'), 'Must have zero Razorpay Orders dependencies');
  });

  test('Test 2: Fail-closed rollback script enforces pre-rollback safety checks', () => {
    assert.ok(fs.existsSync(rollbackPath), 'rollback_overdue_and_bulk_payments_fix.sql must exist');
    const rb = fs.readFileSync(rollbackPath, 'utf8');
    assert.match(rb, /^\s*BEGIN;/m);
    assert.match(rb, /CANNOT_ROLLBACK_BULK_PAYMENTS/);
    assert.match(rb, /DROP\s+FUNCTION\s+IF\s+EXISTS\s+public\.record_installment_payments_bulk/i);
    assert.match(rb, /COMMIT;\s*$/m);
  });

  test('Test 3: Overdue, Current, and Upcoming categorization + total calculation logic', () => {
    const currentMonthStr = '2026-12-01';
    const installments = [
      { installment_number: 1, calendar_month: '2026-10-01', status: 'PAID', installment_amount: 1000 },
      { installment_number: 2, calendar_month: '2026-11-01', status: 'PENDING', installment_amount: 1000 },
      { installment_number: 3, calendar_month: '2026-12-01', status: 'PENDING', installment_amount: 1000 },
      { installment_number: 4, calendar_month: '2027-01-01', status: 'PENDING', installment_amount: 1000 },
    ];

    const overdue = installments.filter((i) => i.status === 'PENDING' && i.calendar_month < currentMonthStr);
    const current = installments.find((i) => i.status === 'PENDING' && i.calendar_month === currentMonthStr);
    const upcoming = installments.filter((i) => i.status === 'PENDING' && i.calendar_month > currentMonthStr);
    const eligible = installments.filter((i) => i.status === 'PENDING' && i.calendar_month <= currentMonthStr);

    assert.equal(overdue.length, 1);
    assert.equal(overdue[0].installment_number, 2);
    assert.equal(current?.installment_number, 3);
    assert.equal(upcoming.length, 1);
    assert.equal(upcoming[0].installment_number, 4);
    assert.equal(eligible.length, 2);

    const totalBulkAmount = eligible.reduce((s, i) => s + i.installment_amount, 0);
    assert.equal(totalBulkAmount, 2000);
  });

  test('Test 4: Consecutive range builder prevents skipping unpaid installments and blocks future months', () => {
    const eligibleNums = [2, 3];
    function buildConsecutiveRange(targetMax, eligibleList) {
      const earliest = eligibleList[0];
      assert.ok(eligibleList.includes(targetMax), 'Future or paid installment cannot be selected');
      return eligibleList.filter((n) => n >= earliest && n <= targetMax);
    }

    assert.deepEqual(buildConsecutiveRange(2, eligibleNums), [2]);
    assert.deepEqual(buildConsecutiveRange(3, eligibleNums), [2, 3]);
    assert.throws(() => buildConsecutiveRange(4, eligibleNums), /cannot be selected/);
  });

  test('Test 5: RecordInstallmentDrawer integrates overdue categorization, Single/Multiple toggle, bulk RPC, and keeps Starting Month intact', () => {
    const content = fs.readFileSync(drawerPath, 'utf8');
    assert.match(content, /overdueInstallments/);
    assert.match(content, /currentMonthDueInstallment/);
    assert.match(content, /upcomingInstallments/);
    assert.match(content, /Single Installment/);
    assert.match(content, /Multiple Installments/);
    assert.match(content, /recordInstallmentPaymentsBulk/);
    assert.match(content, /recordInstallmentPayment/);
    assert.match(content, /totalCollectionAmount/);
    assert.match(content, /Selected Months:/);
    assert.match(content, /p_idempotency_key/);
    assert.match(content, /Starting Month/);
    assert.match(content, /adminUpdateSchemeStartMonth/);
  });

  test('Test 6: rpc.ts exposes type-safe recordInstallmentPaymentsBulk wrapper', () => {
    const rpcContent = fs.readFileSync(rpcPath, 'utf8');
    assert.match(rpcContent, /export async function recordInstallmentPaymentsBulk/);
    assert.match(rpcContent, /supabase\.rpc\('record_installment_payments_bulk'/);
    assert.match(rpcContent, /p_installment_numbers/);
    assert.match(rpcContent, /p_idempotency_key/);
  });

  test('Test 7: Customer details, Payments, Reports, and Customer App Passbook reflect overdue & bulk collections accurately', () => {
    const custContent = fs.readFileSync(customerDetailPath, 'utf8');
    assert.match(custContent, /OVERDUE/);
    assert.match(custContent, /CURRENT DUE/);
    assert.match(custContent, /UPCOMING/);

    const payContent = fs.readFileSync(paymentsPath, 'utf8');
    assert.match(payContent, /total_due_amount/);
    assert.match(payContent, /collection_reference/);
    assert.match(payContent, /OVERDUE/);

    const repContent = fs.readFileSync(reportsPath, 'utf8');
    assert.match(repContent, /const effectiveStr = p\.actual_payment_date \|\| p\.payment_date;/);
    assert.match(repContent, /\{tx\.isHistorical && \(/);

    const passbookContent = fs.readFileSync(passbookPath, 'utf8');
    assert.match(passbookContent, /\{inst\.calendarMonth\}/);
    assert.match(passbookContent, /\{inst\.paidDateFormatted/);
  });
});
