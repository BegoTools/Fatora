export function isValidPhone(phone: string): boolean {
  const trimmed = phone.trim();
  if (!trimmed) return true;
  if (!/^[0-9+\-()\s]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 20;
}

export function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  if (!trimmed) return true;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function parseStrictNumber(
  raw: unknown,
  options?: { allowNegative?: boolean; max?: number; defaultWhenEmpty?: number },
): { ok: true; value: number } | { ok: false; reason: string } {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    if (options?.defaultWhenEmpty !== undefined) {
      return { ok: true, value: options.defaultWhenEmpty };
    }
    return { ok: false, reason: 'missing' };
  }

  let value: number;
  if (typeof raw === 'number') {
    value = raw;
  } else {
    let str = String(raw).trim();
    // Convert Arabic-Indic digits if present
    str = str.replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
    str = str.replace(/٫/g, '.');
    // Support decimal comma (e.g. "12,5" or "9,75")
    if (/^-?\d+,\d+$/.test(str)) {
      str = str.replace(',', '.');
    } else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(str)) {
      str = str.replace(/,/g, '');
    }
    if (!/^-?\d+(\.\d+)?$/.test(str)) {
      return { ok: false, reason: 'not_a_number' };
    }
    value = Number(str);
  }

  if (!Number.isFinite(value)) {
    return { ok: false, reason: 'not_finite' };
  }
  if (!options?.allowNegative && value < 0) {
    return { ok: false, reason: 'negative' };
  }
  if (options?.max !== undefined && value > options.max) {
    return { ok: false, reason: 'exceeds_max' };
  }
  return { ok: true, value };
}
