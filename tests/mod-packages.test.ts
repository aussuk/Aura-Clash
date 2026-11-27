import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { inspectModPackage } from "../src/game/modPackages";
import {
  applyPackageTransactionResult,
  resolvePackageTileImage,
} from "../src/game/modPackageRuntime";

function packageZip(
  manifest: Record<string, unknown>,
  files: Record<string, string | Uint8Array> = { "mod.js": "export default {};" }
): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    "manifest.json": strToU8(JSON.stringify(manifest)),
  };
  for (const [path, content] of Object.entries(files)) {
    entries[path] = typeof content === "string" ? strToU8(content) : content;
  }
  return zipSync(entries);
}

function validManifest(overrides: Record<string, unknown> = {}) {
  return {
    id: "example.mod",
    name: "Example Mod",
    version: "1.0.0",
    apiVersion: "1",
    description: "An example package.",
    entry: "mod.js",
    ...overrides,
  };
}

describe("mod package inspection", () => {
  it("accepts a valid package and reports its compatibility and files", () => {
    const packageFile = packageZip(validManifest(), {
      "mod.js": "throw new Error('Package inspection must not execute this.');",
      "README.md": "Example docs",
      "assets/icon.svg": "<svg/>",
    });

    const inspected = inspectModPackage("example.zip", packageFile);

    expect(inspected.manifest.id).toBe("example.mod");
    expect(inspected.compatibility).toBe("compatible");
    expect(inspected.files.map(file => file.path)).toEqual([
      "manifest.json",
      "mod.js",
      "README.md",
      "assets/icon.svg",
    ]);
  });

  it("reports newer and incompatible API versions without running the entry", () => {
    const newer = inspectModPackage(
      "newer.zip",
      packageZip(validManifest({ apiVersion: "2" }))
    );
    const older = inspectModPackage(
      "older.zip",
      packageZip(validManifest({ apiVersion: "0" }))
    );

    expect(newer.compatibility).toBe("requires-newer-api");
    expect(older.compatibility).toBe("incompatible-api");
  });

  it("extracts supported tile image assets from a package", () => {
    const png = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const inspected = inspectModPackage(
      "with-image.zip",
      packageZip(validManifest(), {
        "mod.js": "export default {};",
        "assets/eclipse.png": png,
      })
    );

    expect(inspected.assets).toEqual([
      { path: "assets/eclipse.png", mimeType: "image/png", bytes: png },
    ]);
  });

  it("rejects image assets whose contents do not match their file type", () => {
    expect(() => inspectModPackage(
      "invalid-image.zip",
      packageZip(validManifest(), {
        "mod.js": "export default {};",
        "assets/eclipse.png": "not a PNG",
      })
    )).toThrow(/invalid image\/png data/);
  });

  it("rejects unsafe archive paths", () => {
    const packageFile = zipSync({
      "manifest.json": strToU8(JSON.stringify(validManifest())),
      "mod.js": strToU8("export default {};"),
      "../escape.txt": strToU8("invalid"),
    });

    expect(() => inspectModPackage("unsafe.zip", packageFile)).toThrow(/Unsafe ZIP path/);
  });

  it("rejects a missing entry point and invalid manifests", () => {
    expect(() =>
      inspectModPackage(
        "missing.zip",
        packageZip(validManifest({ entry: "missing.js" }))
      )
    ).toThrow(/entry point does not exist/);

    expect(() =>
      inspectModPackage("invalid.zip", packageZip(validManifest({ version: "wrong" })))
    ).toThrow(/semantic version/);

    expect(() =>
      inspectModPackage(
        "traversal.zip",
        packageZip(validManifest({ entry: "../mod.js" }), {
          "../mod.js": "export default {};",
        })
      )
    ).toThrow(/Unsafe ZIP path/);
  });

  it("rejects non-ZIP names, malformed archives, and oversized archives", () => {
    expect(() => inspectModPackage("not-a-zip.txt", new Uint8Array([1]))).toThrow(/\.zip/);
    expect(() => inspectModPackage("broken.zip", new Uint8Array([1, 2, 3]))).toThrow(/Invalid ZIP/);
    expect(() =>
      inspectModPackage("large.zip", new Uint8Array(10 * 1024 * 1024 + 1))
    ).toThrow(/10 MiB/);
  });
});

describe("package state transactions", () => {
  it("applies returned state and publishes announcements from the package bridge", () => {
    const state = {
      turnNumber: 4,
      modData: {},
      publicAnnouncements: [{ text: "Earlier", turn: 3 }],
    };
    const context = {
      event: "movement",
      player: 1 as const,
      action: { type: "move" },
      state,
      announcements: () => {
        throw new Error("The callback must not cross the package bridge.");
      },
    };

    applyPackageTransactionResult(context, {
      state: { turnNumber: 5, modData: { eclipse: true } },
      announcements: ["Eclipse: Player 1 aura 2; Player 2 aura 1."],
    });

    expect(state.modData).toEqual({ eclipse: true });
    expect(state.publicAnnouncements).toEqual([
      { text: "Earlier", turn: 3 },
      { text: "Eclipse: Player 1 aura 2; Player 2 aura 1.", turn: 5 },
    ]);
  });

  it("rejects malformed package transaction results", () => {
    const context = {
      event: "movement",
      player: 1 as const,
      action: { type: "move" },
      state: {},
      announcements: () => {},
    };

    expect(() => applyPackageTransactionResult(context, {
      state: [],
      announcements: [],
    })).toThrow(/invalid state transaction result/);
  });
});

describe("package tile image sources", () => {
  it("uses bundled assets and accepts supported HTTPS image URLs", () => {
    const assets = new Map([["assets/moon.png", "blob:local-image"]]);

    expect(resolvePackageTileImage("assets/moon.png", assets))
      .toBe("blob:local-image");
    expect(resolvePackageTileImage(
      "https://images.example.test/moon.webp?size=small",
      assets
    )).toBe("https://images.example.test/moon.webp?size=small");
  });

  it("rejects insecure, unsupported, or missing image sources", () => {
    const assets = new Map<string, string>();

    expect(() => resolvePackageTileImage(
      "http://images.example.test/moon.png",
      assets
    )).toThrow(/HTTPS/);
    expect(() => resolvePackageTileImage(
      "https://images.example.test/moon.svg",
      assets
    )).toThrow(/HTTPS/);
    expect(() => resolvePackageTileImage("assets/missing.png", assets))
      .toThrow(/missing from the package/);
  });
});
