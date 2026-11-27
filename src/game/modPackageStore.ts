import type { ModManifest } from "./modPackages";

export type InstalledModPackage = {
  key: string;
  manifest: ModManifest;
  archiveHash: string;
  archiveBytes: ArrayBuffer;
  entrySource: string;
  installedAt: number;
};

const DATABASE_NAME = "aura-clash-mods";
const DATABASE_VERSION = 1;
const STORE_NAME = "packages";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open mod storage."));
  });
}

export async function listInstalledModPackages(): Promise<InstalledModPackage[]> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).getAll();
    request.onsuccess = () => {
      const records = request.result as InstalledModPackage[];
      resolve(records.sort((a, b) =>
        a.manifest.name.localeCompare(b.manifest.name)
      ));
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Could not read installed mods."));
    transaction.oncomplete = () => database.close();
  });
}

export async function saveInstalledModPackage(
  packageRecord: InstalledModPackage
): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(packageRecord);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Could not store the mod package."));
  });
}

export async function removeInstalledModPackage(key: string): Promise<void> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(key);
    transaction.oncomplete = () => {
      database.close();
      resolve();
    };
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Could not remove the mod package."));
  });
}
