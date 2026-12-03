export const round2 = (n: number): number => {
  if (!Number.isFinite(n)) return 0;
  const sign = n < 0 ? -1 : 1;
  const rounded = (sign * Math.round((Math.abs(n) + Number.EPSILON) * 100)) / 100;
  return rounded === 0 ? 0 : rounded;
};

export const sum2 = (arr: number[]): number => {
  return round2(arr.reduce((s, n) => s + (!Number.isFinite(n) ? 0 : n), 0));
};
