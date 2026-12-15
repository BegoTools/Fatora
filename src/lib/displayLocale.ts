/** Keep dates and amounts in the same digits regardless of the OS locale. */
export function displayLocale(isRTL: boolean) {
  return isRTL ? 'ar-EG-u-nu-latn' : 'en-US';
}
