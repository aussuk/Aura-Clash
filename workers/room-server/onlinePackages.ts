import {
  inspectModPackage,
  MAX_MOD_PACKAGE_BYTES,
} from "../../src/game/modPackages.ts";
import type { OnlineModRuntime, UploadedOnlineMod } from "./quickjsMods.ts";

export type OnlineModRequirement = Pick<UploadedOnlineMod, "manifest" | "archiveHash">;

const MAX_ONLINE_PACKAGE_COUNT = 8;
const MAX_ONLINE_PACKAGE_TOTAL_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_PACKAGE_LENGTH = Math.ceil(MAX_MOD_PACKAGE_BYTES / 3) * 4;

export async function inspectOnlinePackages(value: unknown): Promise<UploadedOnlineMod[]> {
  if (!Array.isArray(value)) {
    throw new Error("Uploaded mod packages must be an array.");
  }
  if (value.length > MAX_ONLINE_PACKAGE_COUNT) {
    throw new Error(`A room can use at most ${MAX_ONLINE_PACKAGE_COUNT} uploaded mods.`);
  }

  const uploaded: UploadedOnlineMod[] = [];
  const ids = new Set<string>();
  let totalBytes = 0;
  for (const candidate of value) {
    if (!candidate ||
        typeof candidate !== "object" ||
        typeof (candidate as Record<string, unknown>).archiveBase64 !== "string") {
      throw new Error("An uploaded mod package is malformed.");
    }

    const encoded = (candidate as { archiveBase64: string }).archiveBase64;
    if (encoded.length === 0 || encoded.length > MAX_BASE64_PACKAGE_LENGTH ||
        encoded.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      throw new Error("An uploaded mod package has invalid or oversized base64 data.");
    }

    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const binary = atob(encoded);
      bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    } catch {
      throw new Error("An uploaded mod package is not valid base64.");
    }
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_ONLINE_PACKAGE_TOTAL_BYTES) {
      throw new Error("Uploaded mod packages exceed the 10 MiB room limit.");
    }

    const inspected = inspectModPackage("upload.zip", bytes);
    if (inspected.compatibility !== "compatible") {
      throw new Error(
        `Mod ${inspected.manifest.id} requires incompatible mod API ${inspected.manifest.apiVersion}.`
      );
    }
    if (ids.has(inspected.manifest.id)) {
      throw new Error(`The room uploads mod ${inspected.manifest.id} more than once.`);
    }
    ids.add(inspected.manifest.id);

    const digest = await crypto.subtle.digest("SHA-256", bytes.buffer);
    uploaded.push({
      manifest: inspected.manifest,
      archiveHash: Array.from(new Uint8Array(digest), byte =>
        byte.toString(16).padStart(2, "0")
      ).join(""),
      archiveBase64: encoded,
      entrySource: inspected.entrySource,
    });
  }
  return uploaded;
}

export function verifyPackageSelection(
  mods: unknown,
  uploaded: readonly OnlineModRuntime[]
): void {
  if (!Array.isArray(mods)) {
    throw new Error("The room mod list must be an array.");
  }
  const uploadedIds = new Set(uploaded.map(item => item.manifest.id));
  const selectedIds = new Set<string>();
  for (const candidate of mods) {
    if (!candidate ||
        typeof candidate !== "object" ||
        typeof (candidate as Record<string, unknown>).id !== "string" ||
        typeof (candidate as Record<string, unknown>).version !== "string") {
      throw new Error("The room contains invalid mod metadata.");
    }
    const metadata = candidate as { id: string; version: string };
    if (selectedIds.has(metadata.id)) {
      throw new Error(`The room lists mod ${metadata.id} more than once.`);
    }
    selectedIds.add(metadata.id);
    const packageForMod = uploaded.find(item => item.manifest.id === metadata.id);
    if (packageForMod && packageForMod.manifest.version !== metadata.version) {
      throw new Error(`Uploaded package ${metadata.id} does not match the selected version.`);
    }
  }

  for (const uploadedId of uploadedIds) {
    if (!selectedIds.has(uploadedId)) {
      throw new Error(`Uploaded mod ${uploadedId} is not selected for this room.`);
    }
  }

}

export function hasMatchingRequiredPackages(
  required: readonly OnlineModRequirement[],
  uploaded: readonly OnlineModRuntime[]
): boolean {
  return required.every(expected =>
    uploaded.some(candidate =>
      candidate.manifest.id === expected.manifest.id &&
      candidate.manifest.version === expected.manifest.version &&
      candidate.archiveHash === expected.archiveHash
    )
  );
}
