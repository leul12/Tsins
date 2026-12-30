// Pure sync-queue logic, kept free of React Native imports so it can be tested.

export type WriteOperation = "upsert" | "update" | "delete";

export interface QueuedWrite {
  id: string;
  table: string;
  operation: WriteOperation;
  /** Columns that identify the row. */
  key: Record<string, unknown>;
  /** Only the columns that changed, so members do not overwrite each other. */
  values: Record<string, unknown>;
  onConflict?: string;
}

type Row = Record<string, unknown>;

export interface CheckupRowLike extends Row {
  checkup_items?: Row[] | null;
}

export interface RemoteRows {
  pregnancy: Row;
  checkups: CheckupRowLike[];
  logs: Row[];
  reminders: Row[];
}

function sameKey(a: Row, b: Row): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function matches(row: Row, key: Row): boolean {
  return Object.keys(key).every((column) => row[column] === key[column]);
}

/** Adds a write, folding it into any queued write for the same row. */
export function coalesce(queue: QueuedWrite[], write: QueuedWrite): QueuedWrite[] {
  const index = queue.findIndex((item) => item.table === write.table && sameKey(item.key, write.key));
  if (index < 0) return [...queue, write];
  const existing = queue[index];
  if (write.operation === "delete" || existing.operation === "delete") {
    return [...queue.slice(0, index), ...queue.slice(index + 1), write];
  }
  const merged: QueuedWrite = {
    ...write,
    operation: existing.operation === "upsert" ? "upsert" : write.operation,
    values: { ...existing.values, ...write.values },
    onConflict: write.onConflict ?? existing.onConflict,
  };
  return queue.map((item, position) => position === index ? merged : item);
}

function applyToList(rows: Row[], write: QueuedWrite, blank: Row = {}): Row[] {
  if (write.operation === "delete") return rows.filter((row) => !matches(row, write.key));
  if (rows.some((row) => matches(row, write.key))) {
    return rows.map((row) => matches(row, write.key) ? { ...row, ...write.values } : row);
  }
  return write.operation === "upsert" ? [...rows, { ...blank, ...write.key, ...write.values }] : rows;
}

/** Lays changes that have not reached the server yet over freshly fetched rows. */
export function applyPending(rows: RemoteRows, queue: QueuedWrite[]): RemoteRows {
  return queue.reduce<RemoteRows>((current, write) => {
    switch (write.table) {
      case "pregnancies":
        return matches(current.pregnancy, write.key)
          ? { ...current, pregnancy: { ...current.pregnancy, ...write.values } }
          : current;
      case "checkups":
        if (write.operation === "upsert" && write.values.pregnancy_id !== current.pregnancy.id) return current;
        return { ...current, checkups: applyToList(current.checkups, write, { checkup_items: [], attachments: [] }) };
      case "checkup_items":
        return {
          ...current,
          checkups: current.checkups.map((checkup) => checkup.id === write.key.checkup_id
            ? { ...checkup, checkup_items: applyToList(checkup.checkup_items ?? [], write) }
            : checkup),
        };
      case "log_entries":
        if (write.operation === "upsert" && write.values.pregnancy_id !== current.pregnancy.id) return current;
        return { ...current, logs: applyToList(current.logs, write) };
      case "reminders":
        return { ...current, reminders: applyToList(current.reminders, write) };
      default:
        return current;
    }
  }, rows);
}

/** True when the server refused the change itself, so retrying cannot help. */
export function isPermanentFailure(status: number): boolean {
  return status >= 400 && status < 500 && ![401, 408, 425, 429].includes(status);
}
