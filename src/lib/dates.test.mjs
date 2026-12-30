import assert from "node:assert/strict";
import test from "node:test";
import { dueDateFromGestationalAge, gestationalAgeFromDueDate, gestationalWeek, reminderTime, uniqueScheduledAt } from "./dates.ts";

test("derives an estimated due date from provider-confirmed weeks and days", () => {
  assert.equal(dueDateFromGestationalAge(12, 3, "2026-12-26"), "2027-07-07");
});

test("calculates completed gestational weeks and days from a due date", () => {
  const assessmentDate = new Date(2026, 11, 26, 12);
  assert.deepEqual(
    gestationalAgeFromDueDate("2027-07-07", assessmentDate),
    { weeks: 12, days: 3 },
  );
  assert.equal(gestationalWeek("2027-07-07", assessmentDate), 13);
});

test("rejects invalid provider dating values instead of saving a bad due date", () => {
  assert.throws(() => dueDateFromGestationalAge(12, 7, "2026-12-26"), RangeError);
  assert.throws(() => dueDateFromGestationalAge(12, 3, "2026-02-30"), RangeError);
});

test("keeps visit times unique", () => {
  const time = "2027-01-07T09:00:00.000Z";
  assert.equal(uniqueScheduledAt(time, []), time);
  assert.equal(uniqueScheduledAt(time, [time, "2027-01-07T09:00:01.000Z"]), "2027-01-07T09:00:02.000Z");
});

test("reminds at nine in the morning, or two hours ahead on the day", () => {
  const visit = new Date(2027, 0, 7, 14, 30);
  assert.deepEqual(reminderTime(visit.toISOString(), 2), new Date(2027, 0, 5, 9, 0));
  assert.deepEqual(reminderTime(visit.toISOString(), 0), new Date(2027, 0, 7, 12, 30));
});
