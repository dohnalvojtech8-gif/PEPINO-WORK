// Ukládání v prohlížeči: texty v localStorage, beaty a hlas v IndexedDB.

const KEY = 'slabikar.v1';

export function loadState() {
  try {
    return JSON.parse(localStorage.getItem(KEY));
  } catch {
    return null;
  }
}

/** Vrátí false, když prohlížeč uložení odmítne. */
export function saveState(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function withFiles(mode, action) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('slabikar', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('beats');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('beats', mode);
      const request = action(tx.objectStore('beats'));
      tx.oncomplete = () => {
        open.result.close();
        resolve(request.result);
      };
      tx.onerror = tx.onabort = () => reject(tx.error);
    };
  });
}

export function saveBlob(id, blob) {
  // Požádá prohlížeč, ať nahrávky sám nemaže, když dochází místo.
  navigator.storage?.persist?.().catch(() => {});
  return withFiles('readwrite', (s) => s.put(blob, id));
}
export const loadBlob = (id) => withFiles('readonly', (s) => s.get(id));
export const deleteBlob = (id) => withFiles('readwrite', (s) => s.delete(id));
