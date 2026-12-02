export interface LaunchWheelGesture {
  distance: number;
  direction: number;
  lastAt: number;
}

export const EMPTY_LAUNCH_WHEEL_GESTURE: LaunchWheelGesture = { distance: 0, direction: 0, lastAt: 0 };

export function launchWheelPixels(
  event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "shiftKey">,
  viewportHeight: number
) {
  if (event.ctrlKey || event.shiftKey || !Number.isFinite(event.deltaY) ||
      !Number.isFinite(event.deltaX) || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return 0;
  const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewportHeight : 1;
  return event.deltaY * scale;
}

export function advanceLaunchWheelGesture(previous: LaunchWheelGesture, pixels: number, now: number): LaunchWheelGesture {
  if (!Number.isFinite(pixels) || pixels === 0) return previous;
  const direction = Math.sign(pixels);
  // A pause or reversal begins a new gesture, including with reversed trackpad settings.
  const reset = now - previous.lastAt > 240 || direction !== previous.direction;
  return { distance: (reset ? 0 : previous.distance) + Math.abs(pixels), direction, lastAt: now };
}
