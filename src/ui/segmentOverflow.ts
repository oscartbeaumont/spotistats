/** Whether a segmented control's items are wider than the control. */
export function segmentedOverflows(
  scrollWidth: number,
  clientWidth: number,
): boolean {
  return scrollWidth > clientWidth;
}
