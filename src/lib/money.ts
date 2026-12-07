function roundToDecimals(n: number, decimals: number): number {
  if (!Number.isFinite(n) || n === 0) return 0;
  const sign = n < 0 ? -1 : 1;
  const abs = Math.abs(n);
  if (abs >= 1e12) return n;
  // Normalize via 15-significant-digit scientific notation before shifting decimals
  // so IEEE-754 binary half-cent tails (e.g. 35.855 -> 35.854999999999997) round
  // cleanly away from zero without NaN on small exponents like 1e-7.
  const [coeff, expStr] = abs.toExponential(14).split('e');
  const shiftedExp = Number(expStr) + decimals;
  const scaled = Number(`${coeff}e${shiftedExp}`);
  const factor = 10 ** decimals;
  const rounded = (sign * Math.round(scaled)) / factor;
  return rounded === 0 ? 0 : rounded;
}

export const round2 = (n: number): number => roundToDecimals(n, 2);

export const round6 = (n: number): number => roundToDecimals(n, 6);

export const sum2 = (arr: number[]): number => {
  return round2(arr.reduce((s, n) => s + (!Number.isFinite(n) ? 0 : n), 0));
};
