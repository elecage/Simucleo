// The phone's attitude as the motion sensor's values.
import assert from "node:assert/strict";
import test from "node:test";
import { TiltFollower, tiltOf } from "../src/phone/tilt.ts";

const near = (a: { roll: number; pitch: number } | null, roll: number, pitch: number) => {
  assert.ok(a);
  assert.ok(Math.abs(a.roll - roll) < 0.01 && Math.abs(a.pitch - pitch) < 0.01, JSON.stringify(a));
};
const at = (beta: number, gamma: number, alpha = 0) => ({ alpha, beta, gamma });

test("the right edge down is roll, the lower edge down is pitch", () => {
  near(tiltOf(at(0, 0), 0), 0, 0);
  near(tiltOf(at(0, 30), 0), 30, 0);
  near(tiltOf(at(30, 0), 0), 0, 30);
  near(tiltOf(at(-20, -10), 0), -10, -20);
  assert.equal(tiltOf({ alpha: null, beta: null, gamma: null }, 0), null);
});

test("a turned screen: what is seen counts, not how the phone is built", () => {
  // Turned left (its right edge on top): the screen's lower edge is the phone's left one.
  near(tiltOf(at(0, -30), 90), 0, 30);
  // And its left edge is the phone's top.
  near(tiltOf(at(-30, 0), 90), -30, 0);
  near(tiltOf(at(0, 30), 270), 0, 30);
  near(tiltOf(at(20, 0), 180), 0, -20);
});

test("upright, the roll stays; face down it ends at the sensor's range", () => {
  near(tiltOf(at(90, 40), 0, { roll: 12, pitch: 80 }), 12, 90);
  assert.equal(Math.abs(tiltOf(at(180, 1), 0)!.roll), 90);
});

test("following: whole degrees, a rate while turning, still when held still", () => {
  const f = new TiltFollower();
  assert.deepEqual(f.held(at(0, 0), 0, 0), { roll: 0, pitch: 0, gx: 0, gy: 0, gz: 0, ax: 0, ay: 0, az: 0 });
  assert.equal(f.held(at(0, 5), 0, 20), null); // too soon
  assert.deepEqual(f.held(at(0, 10), 0, 100), { roll: 10, gx: 100 });
  assert.deepEqual(f.held(at(0, 10.2), 0, 200), { gx: 0 }); // a hand's tremble
  assert.equal(f.held(at(0, 10.1), 0, 300), null);
  // The heading over north, turned left: about Z.
  const g = new TiltFollower();
  g.held(at(0, 0, 355), 0, 0);
  assert.deepEqual(g.held(at(0, 0, 5), 0, 100), { gz: 100 });
  // Back from another app: no wild rate.
  assert.deepEqual(g.held(at(40, 0, 5), 0, 9000), { pitch: 40, gz: 0 });
});

test("level is how it was held when told so", () => {
  const f = new TiltFollower();
  f.held(at(40, 5), 0, 0);
  f.setLevel();
  const now = f.held(at(40, 5), 0, 60)!;
  assert.deepEqual([now.roll, now.pitch, now.gx, now.gy], [0, 0, 0, 0]);
  assert.equal(f.held(at(50, 5), 0, 160)!.pitch, 10);
});

test("a shake: the hardest jolt between two values, and none of a hand's own", () => {
  const f = new TiltFollower();
  f.held(at(0, 0), 0, 0);
  f.shaken(0.5, 0.5, 0.5, 0);
  assert.equal(f.held(at(0, 0), 0, 60), null);
  f.shaken(19.62, 0, 0, 0);
  f.shaken(1, 0, 0, 0);
  assert.deepEqual(f.held(at(0, 0), 0, 120), { ay: 2 });
  assert.deepEqual(f.held(at(0, 0), 0, 180), { ay: 0 });
});
