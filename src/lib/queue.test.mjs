import assert from "node:assert/strict";
import test from "node:test";
import { applyPending, coalesce, isPermanentFailure } from "./queue.ts";

const write = (id, table, operation, key, values = {}) => ({ id, table, operation, key, values });
const rows = () => ({
  pregnancy: { id: "p1", due_date: "2027-07-07" },
  checkups: [{ id: "v1", notes: "old", location: "Clinic A", checkup_items: [{ checkup_id: "v1", item_key: "bp", done: false }] }],
  logs: [{ id: "l1", pregnancy_id: "p1" }],
  reminders: [],
});

test("folds keystrokes into one write and keeps other columns", () => {
  const queue = [
    write("1", "checkups", "update", { id: "v1" }, { notes: "h" }),
    write("2", "checkups", "update", { id: "v1" }, { notes: "hi" }),
    write("3", "checkups", "update", { id: "v1" }, { location: "B" }),
  ].reduce(coalesce, []);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].id, "3");
  assert.deepEqual(queue[0].values, { notes: "hi", location: "B" });
});

test("an edit to an unsent new visit stays an insert", () => {
  const queue = [
    write("1", "checkups", "upsert", { id: "v2" }, { pregnancy_id: "p1", label: "New" }),
    write("2", "checkups", "update", { id: "v2" }, { label: "Scan" }),
  ].reduce(coalesce, []);
  assert.equal(queue[0].operation, "upsert");
  assert.deepEqual(queue[0].values, { pregnancy_id: "p1", label: "Scan" });
});

test("a delete replaces earlier writes and is still sent", () => {
  const queue = [
    write("1", "log_entries", "upsert", { id: "l2" }, { pregnancy_id: "p1" }),
    write("2", "log_entries", "delete", { id: "l2" }),
  ].reduce(coalesce, []);
  assert.deepEqual(queue.map((item) => item.operation), ["delete"]);
});

test("a refresh keeps unsent typing and the partner's other changes", () => {
  const remote = rows();
  remote.checkups[0].location = "Clinic B";
  const result = applyPending(remote, [
    write("1", "checkups", "update", { id: "v1" }, { notes: "still typing" }),
    write("2", "checkup_items", "update", { checkup_id: "v1", item_key: "bp" }, { done: true }),
  ]);
  assert.equal(result.checkups[0].notes, "still typing");
  assert.equal(result.checkups[0].location, "Clinic B");
  assert.equal(result.checkups[0].checkup_items[0].done, true);
});

test("a refresh keeps unsent additions and deletions", () => {
  const result = applyPending(rows(), [
    write("1", "checkups", "upsert", { id: "v2" }, { pregnancy_id: "p1", label: "Scan" }),
    write("2", "log_entries", "delete", { id: "l1" }),
    write("3", "log_entries", "upsert", { id: "other" }, { pregnancy_id: "another" }),
  ]);
  assert.deepEqual(result.checkups.map((item) => item.id), ["v1", "v2"]);
  assert.deepEqual(result.checkups[1].checkup_items, []);
  assert.deepEqual(result.logs, []);
});

test("does not bring back a visit the partner deleted", () => {
  const remote = { ...rows(), checkups: [] };
  assert.deepEqual(applyPending(remote, [write("1", "checkups", "update", { id: "v1" }, { notes: "x" })]).checkups, []);
});

test("retries connection and session problems but not refusals", () => {
  assert.deepEqual([0, 401, 429, 500, 503].map(isPermanentFailure), [false, false, false, false, false]);
  assert.deepEqual([400, 403, 409].map(isPermanentFailure), [true, true, true]);
});
