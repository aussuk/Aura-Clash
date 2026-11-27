import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";

export const MOD_API_VERSION = "1";

export const MAX_MOD_PACKAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 256;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_ARCHIVE_CONTENT_BYTES = 32 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const MAX_TILE_IMAGE_BYTES = 4 * 1024 * 1024;

export type PackageImageAsset = {
  path: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  bytes: Uint8Array;
};

export type ModManifest = {
  id: string;
  name: string;
  version: string;
  apiVersion: string;
  description: string;
  entry: string;
};

export type ModCompatibility =
  | "compatible"
  | "requires-newer-api"
  | "incompatible-api";

export type InspectedPackage = {
  manifest: ModManifest;
  compatibility: ModCompatibility;
  files: { path: string; size: number }[];
  entrySource: string;
  assets: PackageImageAsset[];
};

type ArchiveFile = {
  path: string;
  expectedSize?: number;
  actualSize: number;
  manifestChunks?: Uint8Array[];
  contentChunks: Uint8Array[];
};

export function inspectModPackage(
  fileName: string,
  archiveBytes: Uint8Array
): InspectedPackage {
  if (!fileName.toLowerCase().endsWith(".zip")) {
    throw new Error("Choose a .zip mod package.");
  }
  if (archiveBytes.byteLength === 0 || archiveBytes.byteLength > MAX_MOD_PACKAGE_BYTES) {
    throw new Error("The ZIP must be between 1 byte and 10 MiB.");
  }
  if (archiveBytes.byteLength < 4 ||
      archiveBytes[0] !== 0x50 ||
      archiveBytes[1] !== 0x4b ||
      archiveBytes[2] !== 0x03 ||
      archiveBytes[3] !== 0x04) {
    throw new Error("Invalid ZIP archive signature.");
  }

  const files: ArchiveFile[] = [];
  const normalizedPaths = new Set<string>();
  let totalInflatedBytes = 0;
  let failure: Error | null = null;
  const unzip = new Unzip(file => {
    if (failure) return;
    try {
      if (files.length >= MAX_FILES) {
        throw new Error("The ZIP contains too many entries.");
      }

      const path = normalizeArchivePath(file.name);
      const normalizedPath = path.toLocaleLowerCase("en-US");
      if (normalizedPaths.has(normalizedPath)) {
        throw new Error(`The ZIP contains a duplicate path: ${path}.`);
      }
      normalizedPaths.add(normalizedPath);

      const isDirectory = file.name.endsWith("/");
      const expectedSize = file.originalSize;
      if (expectedSize === undefined ||
          !Number.isSafeInteger(expectedSize) ||
          expectedSize < 0) {
        throw new Error(`The ZIP entry has an invalid declared size: ${path}.`);
      }
      if (expectedSize > MAX_FILE_BYTES) {
        throw new Error(`The ZIP entry is larger than 8 MiB: ${path}.`);
      }
      if (isDirectory && expectedSize !== 0) {
        throw new Error(`A directory entry contains data: ${path}.`);
      }

      const archiveFile: ArchiveFile = {
        path,
        expectedSize,
        actualSize: 0,
        manifestChunks: path === "manifest.json" ? [] : undefined,
        contentChunks: [],
      };
      files.push(archiveFile);
      file.ondata = (err, chunk, final) => {
        if (failure) return;
        if (err) {
          failure = new Error(`Could not read ZIP entry ${path}: ${err.message}`);
          file.terminate();
          return;
        }

        archiveFile.actualSize += chunk.byteLength;
        totalInflatedBytes += chunk.byteLength;
        if (archiveFile.actualSize > MAX_FILE_BYTES ||
            totalInflatedBytes > MAX_ARCHIVE_CONTENT_BYTES) {
          failure = new Error("The ZIP expands beyond the allowed size limits.");
          file.terminate();
          return;
        }
        if (path === "manifest.json" &&
            archiveFile.actualSize > MAX_MANIFEST_BYTES) {
          failure = new Error("manifest.json must be 64 KiB or smaller.");
          file.terminate();
          return;
        }
        if (path === "manifest.json") archiveFile.manifestChunks!.push(chunk.slice());
        archiveFile.contentChunks.push(chunk.slice());
        if (final && archiveFile.expectedSize !== archiveFile.actualSize) {
          failure = new Error(`The ZIP entry size does not match its header: ${path}.`);
          file.terminate();
        }
      };
      file.start();
    } catch (error) {
      failure = toError(error);
      file.terminate();
    }
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);

  try {
    unzip.push(archiveBytes, true);
  } catch (error) {
    throw failure ?? new Error(`Invalid ZIP archive: ${toError(error).message}`);
  }
  if (failure) throw failure;

  const manifestArchiveFile = files.find(file => file.path === "manifest.json");
  if (!manifestArchiveFile?.manifestChunks || manifestArchiveFile.actualSize === 0) {
    throw new Error("The ZIP must contain a non-empty manifest.json at its root.");
  }

  let manifest: ModManifest;
  try {
    const manifestBytes = concatenate(manifestArchiveFile.manifestChunks);
    manifest = parseManifest(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  } catch (error) {
    throw new Error(`Invalid manifest.json: ${toError(error).message}`);
  }

  const entry = files.find(file => file.path === manifest.entry);
  if (!entry || entry.actualSize === 0) {
    throw new Error(`The entry point does not exist or is empty: ${manifest.entry}.`);
  }
  if (manifest.entry.toLowerCase().endsWith(".ts")) {
    throw new Error("The mod entry point must be compiled JavaScript, not TypeScript.");
  }
  if (entry.actualSize > MAX_ENTRY_BYTES) {
    throw new Error("The mod entry point must be 2 MiB or smaller.");
  }

  let entrySource: string;
  try {
    entrySource = new TextDecoder("utf-8", { fatal: true }).decode(
      concatenate(entry.contentChunks)
    );
  } catch (error) {
    throw new Error(`The mod entry point is not valid UTF-8: ${toError(error).message}`);
  }

  const assets: PackageImageAsset[] = [];
  for (const file of files) {
    if (file.path === "manifest.json" || file.path === manifest.entry) continue;
    const mimeType = getTileImageMimeType(file.path);
    if (!mimeType) continue;
    if (file.actualSize > MAX_TILE_IMAGE_BYTES) {
      throw new Error(`Tile image asset must be 4 MiB or smaller: ${file.path}.`);
    }

    const bytes = concatenate(file.contentChunks);
    if (!hasImageSignature(mimeType, bytes)) {
      throw new Error(`Tile image asset has invalid ${mimeType} data: ${file.path}.`);
    }
    assets.push({ path: file.path, mimeType, bytes });
  }

  return {
    manifest,
    compatibility: getCompatibility(manifest.apiVersion),
    files: files.map(({ path, actualSize }) => ({ path, size: actualSize })),
    entrySource,
    assets,
  };
}

function getTileImageMimeType(
  path: string
): PackageImageAsset["mimeType"] | undefined {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (extension === ".png") return "image/png";
  if (extension === ".jpg" || extension === ".jpeg") return "image/jpeg";
  if (extension === ".webp") return "image/webp";
  return undefined;
}

function hasImageSignature(
  mimeType: PackageImageAsset["mimeType"],
  bytes: Uint8Array
): boolean {
  if (mimeType === "image/png") {
    return bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a;
  }
  if (mimeType === "image/jpeg") {
    return bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff;
  }
  return bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
}

function parseManifest(text: string): ModManifest {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object.");
  }
  const candidate = parsed as Record<string, unknown>;
  const required = ["id", "name", "version", "apiVersion", "description", "entry"];
  for (const field of required) {
    if (typeof candidate[field] !== "string") {
      throw new Error(`Field "${field}" must be a string.`);
    }
  }

  const manifest = candidate as ModManifest;
  if (!/^[a-z0-9][a-z0-9._-]{1,127}$/i.test(manifest.id)) {
    throw new Error("Mod ID must be 2–128 letters, digits, dots, underscores or hyphens.");
  }
  if (!manifest.name.trim() || manifest.name.length > 100) {
    throw new Error("Mod name must be 1–100 characters.");
  }
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(manifest.version)) {
    throw new Error("Mod version must use semantic version format, such as 1.0.0.");
  }
  if (!/^(0|[1-9]\d*)$/.test(manifest.apiVersion)) {
    throw new Error("API version must be a non-negative integer string.");
  }
  if (manifest.description.length > 1000) {
    throw new Error("Mod description must be 1000 characters or fewer.");
  }
  if (!manifest.entry.trim() || !manifest.entry.toLowerCase().endsWith(".js")) {
    throw new Error("Entry must point to a compiled .js file.");
  }
  normalizeArchivePath(manifest.entry);
  return {
    id: manifest.id,
    name: manifest.name.trim(),
    version: manifest.version,
    apiVersion: manifest.apiVersion,
    description: manifest.description.trim(),
    entry: manifest.entry,
  };
}

function getCompatibility(apiVersion: string): ModCompatibility {
  const requestedVersion = Number(apiVersion);
  const supportedVersion = Number(MOD_API_VERSION);
  if (requestedVersion === supportedVersion) return "compatible";
  return requestedVersion > supportedVersion
    ? "requires-newer-api"
    : "incompatible-api";
}

function normalizeArchivePath(path: string): string {
  if (!path || path.length > 1024 || path.includes("\\") ||
      path.startsWith("/") || path.includes("\0") || path.includes(":")) {
    throw new Error(`Unsafe ZIP path: ${path || "(empty)"}.`);
  }
  const isDirectory = path.endsWith("/");
  const segments = (isDirectory ? path.slice(0, -1) : path).split("/");
  if (segments.some(segment =>
    !segment ||
    segment === "." ||
    segment === ".." ||
    segment.endsWith(".") ||
    segment.endsWith(" ") ||
    /[\u0000-\u001f<>:"|?*]/.test(segment)
  )) {
    throw new Error(`Unsafe ZIP path: ${path}.`);
  }
  return segments.join("/");
}

function concatenate(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
