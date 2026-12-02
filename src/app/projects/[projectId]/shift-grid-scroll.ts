export function scrollShiftGridToNewestColumn(scroller: {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
}) {
  scroller.scrollLeft = scroller.scrollWidth - scroller.clientWidth;
}
