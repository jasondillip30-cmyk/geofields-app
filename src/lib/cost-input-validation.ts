/**
 * F-CT7b: cost inputs on write paths. A redacted value ("hidden") or a non-number must never be silently coerced to 0 / null and saved.
 * `invalidCostInputMessage` checks the cost fields that are PRESENT (undefined and null mean "not sent" and stay with each route's own
 * required-field rules): the literal "hidden", any non-numeric string, an empty string, NaN / Infinity, or a non-number type is an error with a message
 * for a 400. `allowBlank` is for multipart HTML forms, where an unused optional field arrives as "".
 */
export type CostInputField = { label: string; value: unknown };

export function invalidCostInputMessage(fields: CostInputField[], options: { allowBlank?: boolean } = {}): string | null {
  for (const { label, value } of fields) {
    if (value === undefined || value === null) continue;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return `${label} must be a valid number.`;
      continue;
    }
    if (typeof value === "string") {
      const text = value.trim();
      if (text === "") {
        if (options.allowBlank) continue;
        return `${label} is empty. Type the actual amount.`;
      }
      if (text.toLowerCase() === "hidden") {
        return `${label} is "hidden", a redacted placeholder and not an amount. Type the actual amount.`;
      }
      if (!Number.isFinite(Number(text))) return `${label} must be a valid number ("${text.slice(0, 20)}" is not).`;
      continue;
    }
    return `${label} must be a valid number.`;
  }
  return null;
}

/** The cost fields of a purchase requisition create body: line estimates and the service estimate. */
export function requisitionCostInputMessage(body: Record<string, unknown> | null): string | null {
  const lines = Array.isArray(body?.lineItems) ? (body.lineItems as unknown[]) : [];
  return invalidCostInputMessage([
    ...lines.flatMap((line, index) => {
      const row = line && typeof line === "object" ? (line as Record<string, unknown>) : {};
      return [
        { label: `Line ${index + 1} estimated unit cost`, value: row.estimatedUnitCost },
        { label: `Line ${index + 1} estimated total cost`, value: row.estimatedTotalCost }
      ];
    }),
    { label: "Service estimated amount", value: body?.estimatedAmount }
  ]);
}
