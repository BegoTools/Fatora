export function generateSequentialNumber(prefix: string, existingNumbers: string[] | number): string {
  let count = 0;
  if (Array.isArray(existingNumbers)) {
    if (existingNumbers.length === 0) {
      count = 0;
    } else {
      const numbers = existingNumbers.map(n => {
        const match = n.match(/\d+$/);
        return match ? parseInt(match[0], 10) : 0;
      });
      count = Math.max(...numbers);
    }
  } else {
    count = existingNumbers;
  }
  return `${prefix}-${String(count + 1).padStart(5, '0')}`;
}
