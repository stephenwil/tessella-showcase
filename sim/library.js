// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Stephen Wilson (Tessella)
// Tessella Song Library (IndexedDB): store unlimited named .tsp songs in the browser beyond the four
// hardware slots A-D, plus automatic deduplicated recovery snapshots. Zero dependencies.

import { isTsp, tspName } from "./share.js";

export const DB_NAME = "tessella-library";
export const DB_VERSION = 1;
export const STORE_NAME = "songs";
export const MAX_SNAPSHOTS = 6;

function genId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `song-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function toBytes(input) {
  if (input instanceof Uint8Array) return new Uint8Array(input);
  if (input instanceof ArrayBuffer) return new Uint8Array(input.slice(0));
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength));
  return null;
}

function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function exportTspFilename(name) {
  const clean = String(name || "tessella-song")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${clean || "tessella-song"}.tsp`;
}

export function createLibrary(idb = globalThis.indexedDB) {
  let dbPromise = null;

  function openDb() {
    if (!idb) return Promise.reject(new Error("IndexedDB is not available in this browser"));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = idb.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("updatedAt", "updatedAt", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error("Could not open Tessella Song Library"));
      };
    });
    return dbPromise;
  }

  function runTx(mode, fn) {
    return openDb().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_NAME, mode);
          const store = tx.objectStore(STORE_NAME);
          let result;
          try {
            result = fn(store, tx);
          } catch (err) {
            reject(err);
            return;
          }
          tx.oncomplete = () => resolve(result && "result" in result ? result.result : result);
          tx.onerror = () => reject(tx.error || new Error("Song Library transaction failed"));
          tx.onabort = () => reject(tx.error || new Error("Song Library transaction aborted"));
        })
    );
  }

  async function listSongs() {
    const rows = await runTx("readonly", (store) => store.getAll());
    return (rows || [])
      .map((r) => ({ ...r, bytes: toBytes(r.bytes) }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async function getSong(id) {
    const row = await runTx("readonly", (store) => store.get(id));
    return row ? { ...row, bytes: toBytes(row.bytes) } : null;
  }

  async function saveSong({ id = null, name = "", bytes, auto = false, notes = "" }) {
    const raw = toBytes(bytes);
    if (!isTsp(raw)) throw new Error("Not a valid Tessella song (.tsp)");
    const now = Date.now();
    const existing = id ? await getSong(id) : null;
    const resolvedName =
      String(name || "").trim() ||
      (existing && existing.name) ||
      tspName(raw) ||
      "UNTITLED SONG";
    const record = {
      id: existing ? existing.id : id || genId(),
      name: resolvedName,
      bytes: raw,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      auto: Boolean(auto),
      notes: String(notes ?? (existing ? existing.notes : "")),
    };
    await runTx("readwrite", (store) => store.put(record));
    return record;
  }

  async function renameSong(id, newName) {
    const clean = String(newName || "").trim();
    if (!clean) throw new Error("Song name cannot be empty");
    const existing = await getSong(id);
    if (!existing) throw new Error("Song not found");
    const updated = { ...existing, name: clean, updatedAt: Date.now() };
    await runTx("readwrite", (store) => store.put(updated));
    return updated;
  }

  async function duplicateSong(id) {
    const existing = await getSong(id);
    if (!existing) throw new Error("Song not found");
    const now = Date.now();
    const copy = {
      id: genId(),
      name: `${existing.name} (Copy)`,
      bytes: toBytes(existing.bytes),
      createdAt: now,
      updatedAt: now,
      auto: false,
      notes: existing.notes || "",
    };
    await runTx("readwrite", (store) => store.put(copy));
    return copy;
  }

  async function deleteSong(id) {
    await runTx("readwrite", (store) => store.delete(id));
  }

  async function saveSnapshot(bytes, fallbackName = "AUTO SNAPSHOT") {
    const raw = toBytes(bytes);
    if (!isTsp(raw)) return null;
    const all = await listSongs();
    const snaps = all.filter((s) => s.auto);
    if (snaps.length && bytesEqual(snaps[0].bytes, raw)) {
      return snaps[0]; // identical to most recent snapshot — skip duplicate
    }
    const baseName = tspName(raw) || fallbackName;
    const snap = await saveSong({ name: baseName, bytes: raw, auto: true });
    const extras = snaps.slice(MAX_SNAPSHOTS - 1);
    for (const old of extras) {
      await deleteSong(old.id);
    }
    return snap;
  }

  return {
    listSongs,
    getSong,
    saveSong,
    renameSong,
    duplicateSong,
    deleteSong,
    saveSnapshot,
    exportTspFilename,
  };
}

const defaultLib = createLibrary();
export const listSongs = (...a) => defaultLib.listSongs(...a);
export const getSong = (...a) => defaultLib.getSong(...a);
export const saveSong = (...a) => defaultLib.saveSong(...a);
export const renameSong = (...a) => defaultLib.renameSong(...a);
export const duplicateSong = (...a) => defaultLib.duplicateSong(...a);
export const deleteSong = (...a) => defaultLib.deleteSong(...a);
export const saveSnapshot = (...a) => defaultLib.saveSnapshot(...a);
