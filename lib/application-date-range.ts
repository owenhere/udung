/** Parse YYYY-MM-DD into a Date at UTC midnight. */
export function parseYmdUtc(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

export function startOfDayUtc(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function endOfDayUtc(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999)
  );
}

export type ApplicationDateRangeInput = {
  fromMode: "first" | "custom";
  fromDate?: string;
  toMode: "present" | "custom";
  toDate?: string;
};

export type ApplicationDateRangeResult = {
  createdAt?: { $gte?: Date; $lte?: Date };
  from?: string | null;
  to?: string | null;
  error?: string;
};

export function buildApplicationCreatedAtRange(
  input: ApplicationDateRangeInput
): ApplicationDateRangeResult {
  const range: { $gte?: Date; $lte?: Date } = {};
  let fromLabel: string | null = null;
  let toLabel: string | null = null;

  if (input.fromMode === "custom") {
    if (!input.fromDate?.trim()) {
      return { error: "Select a start date or choose First date." };
    }
    const from = parseYmdUtc(input.fromDate);
    if (!from) return { error: "Invalid start date." };
    range.$gte = startOfDayUtc(from);
    fromLabel = input.fromDate.trim();
  } else {
    fromLabel = "first";
  }

  if (input.toMode === "custom") {
    if (!input.toDate?.trim()) {
      return { error: "Select an end date or choose Present." };
    }
    const to = parseYmdUtc(input.toDate);
    if (!to) return { error: "Invalid end date." };
    range.$lte = endOfDayUtc(to);
    toLabel = input.toDate.trim();
  } else {
    toLabel = "present";
  }

  if (range.$gte && range.$lte && range.$gte > range.$lte) {
    return { error: "Start date must be on or before end date." };
  }

  return {
    createdAt: Object.keys(range).length ? range : undefined,
    from: fromLabel,
    to: toLabel,
  };
}
