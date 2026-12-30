import assert from "node:assert/strict";
import test from "node:test";
import { hasWarningSign, isUrgentBloodPressure, parseMeasurement } from "./safety.ts";

test("recognises typed and selected warning signs", () => {
  assert.equal(hasWarningSign("some bleeding since morning"), true);
  assert.equal(hasWarningSign("had a seizure"), true);
  assert.equal(hasWarningSign("my new dress fits well"), false);
  assert.equal(hasWarningSign("", "", ["Fever"]), true);
});

test("treats 160/110 and above as urgent", () => {
  assert.equal(isUrgentBloodPressure("160", "80"), true);
  assert.equal(isUrgentBloodPressure("120", "110"), true);
  assert.equal(isUrgentBloodPressure("159", "109"), false);
});

test("reads measurements and rejects nonsense", () => {
  assert.equal(parseMeasurement("65,5", 25, 300), 65.5);
  assert.equal(parseMeasurement(" 70 ", 25, 300), 70);
  assert.equal(parseMeasurement("7o", 25, 300), null);
  assert.equal(parseMeasurement("900", 25, 300), null);
});
