import type { OperatorAccount, OperatorPermissionSaveResult } from "@/services/operator-permissions";

export function saveNotice(
  operator: Pick<OperatorAccount, "displayName" | "userId">,
  result: OperatorPermissionSaveResult,
  reloaded?: boolean,
) {
  const { confirmedKeys, unconfirmedKeys } = result;
  const lines = [
    `${operator.displayName} (${operator.userId}): ${confirmedKeys.length} confirmed; ${unconfirmedKeys.length} unconfirmed.`,
  ];
  // The service stops at the first uncertain key and returns the remaining keys in submission order.
  const [uncertain, ...skipped] = unconfirmedKeys;
  if (uncertain) {
    if (confirmedKeys.length) lines.push(`Confirmed: ${confirmedKeys.join(", ")}`);
    lines.push(`Verify before retrying: ${uncertain} may or may not have applied.`);
    if (skipped.length) lines.push(`Not attempted: ${skipped.join(", ")}`);
    lines.push("Check your founder session and required MFA before retrying.");
  }
  lines.push(reloaded === undefined ? "Reloading authoritative permissions."
    : reloaded ? "Authoritative permissions reloaded."
    : "Authoritative reload failed. Current access is unavailable; reload before continuing.");
  return lines.join("\n");
}
