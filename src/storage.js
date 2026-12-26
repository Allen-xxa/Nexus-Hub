import { invoke } from '@tauri-apps/api/core';

let entries;
const writes = new Map();
export const editors = new Set();
export const storage = {
  async load() {
    const [saved, roots] = await invoke('storage_load');
    entries = new Map(Object.entries(saved));
    return roots;
  },
  getItem(key) { return entries.get(key) ?? null; },
  async read(key) {
    const value = await invoke('storage_read', { key });
    if (value === null) entries.delete(key);
    else entries.set(key, value);
    return value;
  },
  setItem(key, value, expected = null) {
    const operation = (writes.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
      const committed = await invoke('storage_put', { key, value, expected });
      if (committed) {
        if (value === null) entries.delete(key);
        else entries.set(key, value);
      }
      return committed;
    });
    writes.set(key, operation);
    const clear = () => { if (writes.get(key) === operation) writes.delete(key); };
    operation.then(clear, clear);
    return operation;
  },
  async flush() {
    if (!(await Promise.all([...editors].map((flush) => flush()))).every(Boolean)) return false;
    while (writes.size) {
      const results = await Promise.allSettled(writes.values());
      if (results.some(({ status }) => status === 'rejected')) return false;
    }
    return true;
  },
};
