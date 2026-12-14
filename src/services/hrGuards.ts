/**
 * Pure RBAC & duplicate-click guards for sensitive HR treasury actions.
 */

export function canTriggerPayrollPay(
  canEditHr: boolean,
  payrollStatus: string,
  inFlightIds: ReadonlySet<string>,
  payrollId: string,
): boolean {
  if (!canEditHr) return false;
  if (payrollStatus !== 'approved') return false;
  if (inFlightIds.has(payrollId)) return false;
  return true;
}

export function canTriggerAdvanceRepay(
  canEditHr: boolean,
  advanceStatus: string,
  inFlightIds: ReadonlySet<string>,
  advanceId: string,
): boolean {
  if (!canEditHr) return false;
  if (advanceStatus === 'repaid') return false;
  if (inFlightIds.has(advanceId)) return false;
  return true;
}
