/**
 * Lightweight session-scoped draft store for modals.
 * Preserves unsaved form inputs when a modal is closed via × / 取消 and reopened,
 * and clears cleanly once the form is successfully submitted.
 */
const STORAGE_PREFIX = "vpsoso_modal_draft:";
const memoryDrafts = new Map<string, string>();

export function saveModalDraft<T>(key: string, value: T): void {
  if (!key) return;
  try {
    const serialized = JSON.stringify(value);

    memoryDrafts.set(key, serialized);
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(STORAGE_PREFIX + key, serialized);
    }
  } catch {
    // Ignore serialization or quota errors.
  }
}

export function loadModalDraft<T>(key: string): T | null {
  if (!key) return null;
  try {
    const raw =
      memoryDrafts.get(key) ??
      (typeof sessionStorage !== "undefined"
        ? sessionStorage.getItem(STORAGE_PREFIX + key)
        : null);

    if (!raw) return null;

    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function clearModalDraft(key: string): void {
  if (!key) return;
  memoryDrafts.delete(key);
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.removeItem(STORAGE_PREFIX + key);
    }
  } catch {
    // Ignore storage errors.
  }
}
