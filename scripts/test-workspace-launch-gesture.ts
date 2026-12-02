import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { advanceLaunchWheelGesture, EMPTY_LAUNCH_WHEEL_GESTURE, launchWheelPixels } from "../src/lib/workspace-launch-gesture";
import { canUnlockAllProjectsFromLaunch } from "../src/lib/auth/workspace-launch-access";

const event = { deltaX: 0, deltaY: 30, deltaMode: 0, ctrlKey: false, shiftKey: false };
assert.equal(launchWheelPixels(event, 800), 30);
assert.equal(launchWheelPixels({ ...event, deltaY: -30 }, 800), -30);
assert.equal(launchWheelPixels({ ...event, deltaMode: 1, deltaY: 3 }, 800), 48);
assert.equal(launchWheelPixels({ ...event, deltaMode: 2, deltaY: 1 }, 800), 800);
assert.equal(launchWheelPixels({ ...event, ctrlKey: true }, 800), 0);
assert.equal(launchWheelPixels({ ...event, shiftKey: true }, 800), 0);
assert.equal(launchWheelPixels({ ...event, deltaX: 60 }, 800), 0);
assert.equal(launchWheelPixels({ ...event, deltaY: NaN }, 800), 0);

let gesture = advanceLaunchWheelGesture(EMPTY_LAUNCH_WHEEL_GESTURE, -20, 1000);
gesture = advanceLaunchWheelGesture(gesture, 40, 1030);
assert.equal(gesture.distance, 40, "Reversal must start a fresh gesture, not retain the first direction");
gesture = advanceLaunchWheelGesture(gesture, 130, 1060);
assert.equal(gesture.distance, 170, "A corrected trackpad gesture must cross the overlay threshold");
gesture = advanceLaunchWheelGesture(gesture, -50, 1500);
assert.equal(gesture.distance, 50, "An idle gap must discard old distance and direction");
gesture = advanceLaunchWheelGesture(gesture, -120, 1530);
assert.equal(gesture.distance, 170, "Reversed OS scroll settings must also unlock");
assert.equal(advanceLaunchWheelGesture(gesture, Infinity, 1540), gesture);

let fine = EMPTY_LAUNCH_WHEEL_GESTURE;
for (let i = 0; i < 1000; i++) fine = advanceLaunchWheelGesture(fine, 0.2, 2000 + i);
assert.ok(fine.distance >= 160, "Small trackpad deltas must accumulate rather than disappear");

for (const file of ["src/components/layout/workspace-launch-layer.tsx", "src/app/workspace-launch/workspace-launch-client.tsx"]) {
  const source = readFileSync(file, "utf8");
  assert.ok(source.includes("launchWheelPixels(event, window.innerHeight)"), `${file}: normalize actual wheel events`);
  assert.ok(!source.includes("requiresBottomZoneForWheelUnlock"), `${file}: laptop wheel gestures must not use a phone-only edge gate`);
  assert.ok(source.includes("isWithinBottomEdgeGestureZone("), `${file}: preserve the touch-only edge gate`);
  assert.ok(source.includes("canUnlockAllProjects &&"), `${file}: fallback button must retain role gating`);
  assert.ok(source.includes("All projects\n"), `${file}: provide an explicit clickable fallback`);
}
assert.equal(canUnlockAllProjectsFromLaunch("ADMIN"), true);
assert.equal(canUnlockAllProjectsFromLaunch("MANAGER"), true);
assert.equal(canUnlockAllProjectsFromLaunch("MECHANIC"), false);
assert.equal(canUnlockAllProjectsFromLaunch("FIELD"), false);
console.log("Workspace launch regressions passed: wheel units, both directions, reversal, idle reset, fine deltas, zoom/horizontal exclusion, laptop scope, touch and role guards.");
