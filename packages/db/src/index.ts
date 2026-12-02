export * from './client';
export * from './schema';
export * from './queries';
export * from './accounts';
export { eq, ne, and, or, desc, asc, sql, inArray, notInArray } from 'drizzle-orm';
export type {
  PeriodSummary,
  LeadRow,
  DivisionRow,
  SnapshotRow,
  ClientWithIncomeCount,
  LedgerEntryRow,
} from './queries';
export {
  getAllLedgerEntries,
  getLedgerById,
  getLedgerByAllocation,
  getLedgerByAllocationYTD,
} from './queries';
export {
  getAllSnapshots,
  getAllSnapshotsWithOpenMonths,
  getSnapshotByPeriod,
  insertSnapshot,
  isPeriodLocked,
  deleteSnapshot,
} from './queries';
export {
  getIncomeByPeriod,
  getExpensesByPeriod,
  getLedgerEntriesByPeriod,
  getUncategorizedExpensesCount,
  getDraftInvoicesCount,
  getPeriodTotals,
} from './queries/general';
export {
  getClientsWithIncomeCount,
  getClientById,
  setClientActive,
  getAllClients,
  getActiveClients,
} from './queries';
export { getDivisionWithStatsById, setDivisionActive, getAllDivisions } from './queries';
export { getAllExpenseCategories, getExpenseCategoryById } from './queries';
export type { ExpenseCategoryWithAccount } from './queries/expenses';
export type { ExpenseCategory } from './schema/expense-categories';
export type { Invitation, NewInvitation } from './schema/invitations';

// ── Billing module ────────────────────────────────────────────────────────────
export * from './queries/billing';
export { getNextDocumentNumber, deriveDivisionPrefix } from './lib/document-numbers';
export { bridgeDatabaseEnv } from './env';
export type {
  QuotationRow,
  InvoiceRow,
  QuotationDetail,
  InvoiceDetail,
  ClientStatement,
  ClientBillingRow,
  BillingItemRow,
  BillingItemDetail,
  LineItemDetail,
  OrganisationSettings,
  DivisionBillingSettings,
  AgingBucket,
  AgingRow,
  ClientAgingRow,
  OutstandingInvoiceRow,
  MonthlyInvoiceSummary,
  MonthlyQuotationSummary,
} from './queries/billing';
export {
  getActiveItems,
  getUnlinkedIncomeForClient,
  getStatementYears,
  getAgingReport,
  getClientAgingReport,
  getClientOutstandingInvoices,
  getInvoiceMonthlySummaries,
  getQuotationMonthlySummaries,
} from './queries/billing';

// ── Distribution Settings ──────────────────────────────────────────────────────
export {
  getActiveRates,
  getActiveRateForKey,
  getCurrentRates,
  getAllDistributionSettings,
} from './queries/distribution-settings';
export type { ActiveRates, RateKey } from './queries/distribution-settings';

// ── Accounting ───────────────────────────────────────────────────────────────
export {
  getAllChartAccounts,
  getActiveChartAccounts,
  getChartAccountsByType,
  getChartAccountById,
  getNextAccountCode,
  getJournalEntries,
  getJournalEntryWithLines,
  getJournalLinesForEntries,
  validateJournalLines,
  getNextJournalEntryNumber,
  getAllAccountingPeriods,
  getCurrentOpenPeriod,
  isPeriodOpen,
  getTrialBalance,
  getProfitAndLoss,
  getProfitAndLossByDivision,
  getClientPerformance,
  getBalanceSheet,
  getCashFlowStatement,
  getAnnualFinancialStatements,
  getUnpostedInvoicesReconciliation,
  getUnpostedPaymentsReconciliation,
  getUnpostedExpensesReconciliation,
  getGeneralLedger,
  getAccountingOverview,
  getPeriodRecord,
  ensureOpenPeriod,
  closePeriod,
  lockPeriod,
  getAvailableFiscalYears,
  reopenPeriod,
  getJournalMonthlySummaries,
  getLedgerMonthlySummaries,
} from './queries/accounting';
export type {
  PeriodRecord,
  TrialBalanceRow,
  ProfitAndLossRow,
  AccountDivisionBreakdown,
  ProfitAndLossResult,
  ProfitAndLossByDivisionRow,
  ClientPerformanceRow,
  BalanceSheetAccountRow,
  BalanceSheetResult,
  CashFlowCategoryRow,
  CashFlowResult,
  AnnualFinancialStatementsResult,
  UnpostedPaymentReconciliationRow,
  UnpostedExpenseReconciliationRow,
  GeneralLedgerRow,
  JournalEntryLineRow,
  AccountingOverview,
  AccountingPeriodWithNames,
  MonthlyJournalSummary,
  MonthlyLedgerSummary,
} from './queries/accounting';

// ── Income ─────────────────────────────────────────────────────────────
export {
  getAllIncome,
  getIncomeById,
  getDistinctIncomeMonths,
  getIncomeAllocations,
  getIncomeMonthlySummaries,
} from './queries/income';
export type { IncomeRow, MonthlyIncomeSummary } from './queries/income';
export type {
  ChartAccount,
  NewChartAccount,
  JournalEntry,
  NewJournalEntry,
  JournalLine,
  NewJournalLine,
  AccountingPeriod,
  NewAccountingPeriod,
} from './schema/accounting';

// ── Date utilities ────────────────────────────────────────────────────────────
export { addDays, today } from './lib/date-utils';

// ── Compliance Tracking ───────────────────────────────────────────────────────
export * from './queries/compliance';

// ── Assets Register ───────────────────────────────────────────────────────────
export * from './queries/assets';
