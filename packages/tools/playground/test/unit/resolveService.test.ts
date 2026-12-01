import { type IPlaygroundDocument } from "../../src/next/contracts";
import { ResolveDependenciesAsync } from "../../src/next/resolve/resolutionPolicy";
import { ResolverService } from "../../src/next/resolve/resolverService";
import { CreateWorkerCompiler, type IModuleCompiler } from "../../src/next/resolve/workerCompiler";

function document(overrides: Partial<IPlaygroundDocument> = {}): IPlaygroundDocument {
    return {
        formatVersion: 3,
        executionContract: 1,
        runtime: "babylon-esm",
        language: "TS",
        entry: "index.ts",
        files: { "index.ts": "" },
        backend: "auto",
        framework: { channel: "stable", version: "9.38.0" },
        imports: {},
        ...overrides,
    };
}

describe("Playground resolver", () => {
    it("pins Babylon packages to one exact framework version", async () => {
        const source = ['import { Scene } from "@babylonjs/core";', 'import "@babylonjs/loaders/glTF";', 'import { GridMaterial } from "@babylonjs/materials/grid";'].join("\n");

        const result = await ResolveDependenciesAsync(document({ files: { "index.ts": source } }), { "index.ts": source }, async () => {
            throw new Error("Babylon packages should use the framework pin.");
        });

        expect(result.importMap["@babylonjs/core"]).toBe("https://cdn.babylonjs.com/v9.38.0/esm/babylon.esm.js");
        expect(result.importMap["@babylonjs/loaders/glTF"]).toBe("https://cdn.babylonjs.com/v9.38.0/esm/babylonjs.loaders.esm.js");
        expect(result.resolution.dependencies["@babylonjs/materials/grid"]).toMatchObject({
            version: "9.38.0",
            immutable: true,
        });
    });

    it.each([
        ["preview", { channel: "preview" as const }, "https://preview.babylonjs.com/esm/babylon.esm.js"],
        [
            "snapshot",
            { channel: "snapshot" as const, snapshot: "refs/pull/19255/merge" },
            "https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/refs/pull/19255/merge/esm/babylon.esm.js",
        ],
        ["local", { channel: "local" as const }, "http://127.0.0.1:1374/esm/babylon.esm.js"],
    ])("resolves the %s self-hosted framework channel as mutable", async (_name, framework, expectedUrl) => {
        const source = 'import { Scene } from "@babylonjs/core";';
        const result = await ResolveDependenciesAsync(document({ framework, files: { "index.ts": source } }), { "index.ts": source }, async () => "1.0.0");

        expect(result.importMap["@babylonjs/core"]).toBe(expectedUrl);
        expect(result.resolution.dependencies["@babylonjs/core"].immutable).toBe(false);
    });

    it("pins third-party browser packages, including lite-gl", async () => {
        const source = 'import { createEngine } from "@babylonjs/lite-gl";';
        const result = await ResolveDependenciesAsync(document({ runtime: "esm-module", files: { "index.ts": source } }), { "index.ts": source }, async (packageName) => {
            expect(packageName).toBe("@babylonjs/lite-gl");
            return "1.26.0";
        });

        expect(result.importMap["@babylonjs/lite-gl"]).toBe("https://esm.sh/@babylonjs/lite-gl@1.26.0");
        expect(result.resolution.dependencies["@babylonjs/lite-gl"]).toEqual({
            specifier: "@babylonjs/lite-gl",
            version: "1.26.0",
            url: "https://esm.sh/@babylonjs/lite-gl@1.26.0",
            immutable: true,
        });
    });

    it("reuses immutable dependency pins from a saved document", async () => {
        const source = 'import "example-package";';
        const pinnedUrl = "https://esm.sh/example-package@2.4.1";
        const result = await ResolveDependenciesAsync(
            document({
                runtime: "esm-module",
                files: { "index.ts": source },
                resolution: {
                    policyVersion: 1,
                    dependencies: {
                        "example-package": {
                            specifier: "example-package",
                            version: "2.4.1",
                            url: pinnedUrl,
                            immutable: true,
                        },
                    },
                },
            }),
            { "index.ts": source },
            async () => {
                throw new Error("A saved immutable pin must not be resolved again.");
            }
        );

        expect(result.importMap["example-package"]).toBe(pinnedUrl);
        expect(result.resolution.dependencies["example-package"].version).toBe("2.4.1");
    });

    it("reuses a saved package version for newly imported subpaths", async () => {
        const files = { "index.ts": 'import "react/jsx-runtime"; import "react";' };
        const resolution = {
            policyVersion: 1,
            dependencies: { react: { specifier: "react", url: "https://esm.sh/react@18.3.1", version: "18.3.1", immutable: true } },
        };
        const lookup = vi.fn(async () => "19.0.0");
        const result = await ResolveDependenciesAsync(document({ files, resolution }), files, lookup);
        expect(result.importMap["react/jsx-runtime"]).toBe("https://esm.sh/react@18.3.1/jsx-runtime");
        expect(result.importMap.react).toBe("https://esm.sh/react@18.3.1");
        expect(lookup).not.toHaveBeenCalled();
    });

    it("rejects conflicting saved versions for an imported package", async () => {
        const files = { "index.ts": 'import "react/jsx-runtime";' };
        const resolution = {
            policyVersion: 1,
            dependencies: {
                react: { specifier: "react", url: "https://esm.sh/react@18.3.1", version: "18.3.1", immutable: true },
                "react/jsx-runtime": { specifier: "react/jsx-runtime", url: "https://esm.sh/react@19.0.0/jsx-runtime", version: "19.0.0", immutable: true },
            },
        };
        await expect(ResolveDependenciesAsync(document({ files, resolution }), files, async () => "19.0.0")).rejects.toThrow("Conflicting saved versions for 'react'");
    });

    it("performs a single registry lookup for multiple subpaths of a new package", async () => {
        const files = { "index.ts": 'import "react"; import "react/jsx-runtime";' };
        const lookup = vi.fn(async () => "19.0.0");
        const result = await ResolveDependenciesAsync(document({ files }), files, lookup);
        expect(result.importMap["react/jsx-runtime"]).toBe("https://esm.sh/react@19.0.0/jsx-runtime");
        expect(lookup).toHaveBeenCalledExactlyOnceWith("react", undefined);
    });

    it.each([
        ["Node builtins", 'import "node:fs";', "Node builtin 'node:fs'"],
        ["unprefixed Node builtin subpaths", 'import "fs/promises";', "Node builtin 'fs/promises'"],
        ["missing local files", 'import "./missing";', "Unresolved local import './missing'"],
        ["inherited local filenames", 'import "./constructor";', "Unresolved local import './constructor'"],
        ["absolute local files", 'import "/private/module.js";', "Nonportable local import '/private/module.js'"],
        ["dynamic import expressions", "const name = './module.js'; import(name);", "must use a string literal"],
    ])("rejects %s", async (_name, source, message) => {
        await expect(ResolveDependenciesAsync(document({ files: { "index.ts": source } }), { "index.ts": source }, async () => "1.0.0")).rejects.toThrow(message);
    });

    it("rejects relative imports that traverse above the document root", async () => {
        const source = 'import "../helper";';
        const doc = document({ files: { "index.ts": source, "helper.ts": "" } });
        await expect(ResolveDependenciesAsync(doc, doc.files, async () => "1.0.0")).rejects.toThrow("Unresolved local import '../helper'");
    });

    it.each(["https://esm.sh/@babylonjs/core@8.56.2", "https://cdn.babylonjs.com/v8.56.2/esm/babylon.esm.js"])(
        "rejects mixed Babylon versions from explicit mappings (%s)",
        async (url) => {
            const source = 'import { Scene } from "@babylonjs/core";';
            await expect(
                ResolveDependenciesAsync(
                    document({
                        files: { "index.ts": source },
                        imports: { "@babylonjs/core": url },
                    }),
                    { "index.ts": source },
                    async () => "1.0.0"
                )
            ).rejects.toThrow("Mixed Babylon.js core versions");
        }
    );

    it.each([
        ['import "https://esm.sh/@babylonjs/core@8.56.2";', {}],
        ['import "engine-alias";', { "engine-alias": "https://cdn.jsdelivr.net/npm/@babylonjs/core@8.56.2/+esm" }],
    ])("rejects mixed framework versions through URLs and aliases (%s)", async (source, imports) => {
        const files = { "index.ts": source };
        await expect(ResolveDependenciesAsync(document({ files, imports }), files, async () => "1.0.0")).rejects.toThrow("Mixed Babylon.js core versions");
    });

    it("rejects a same-version framework override with a different module identity", async () => {
        const files = { "index.ts": 'import "@babylonjs/core"; import "@babylonjs/core/Maths/math.vector";' };
        const imports = { "@babylonjs/core": "https://esm.sh/@babylonjs/core@9.38.0" };
        await expect(ResolveDependenciesAsync(document({ files, imports }), files, async () => "1.0.0")).rejects.toThrow("preserve one framework instance");
    });

    it("allows canonical framework aliases and independent Lite GL URLs", async () => {
        const liteGlUrl = "https://esm.sh/@babylonjs/lite-gl@1.26.0";
        const files = { "index.ts": `import "engine-alias"; import "${liteGlUrl}";` };
        const coreUrl = "https://cdn.babylonjs.com/v9.38.0/esm/babylon.esm.js";
        const result = await ResolveDependenciesAsync(document({ files, imports: { "engine-alias": coreUrl } }), files, async () => "1.0.0");
        expect(result.importMap["engine-alias"]).toBe(coreUrl);
        expect(result.resolution.dependencies[liteGlUrl].url).toBe(liteGlUrl);
    });

    it("rejects non-exact stable versions and registry versions", async () => {
        const source = 'import "example-package";';
        const files = { "index.ts": source };
        await expect(ResolveDependenciesAsync(document({ framework: { channel: "stable", version: "latest" }, files }), files, async () => "1.0.0")).rejects.toThrow(
            "requires an exact framework version"
        );
        await expect(ResolveDependenciesAsync(document({ files }), files, async () => "^1.0.0")).rejects.toThrow("to an exact npm version");
    });

    it("rejects unsafe snapshot references", async () => {
        const source = 'import { Scene } from "@babylonjs/core";';
        await expect(
            ResolveDependenciesAsync(
                document({ framework: { channel: "snapshot", snapshot: "../other/path" }, files: { "index.ts": source } }),
                { "index.ts": source },
                async () => "1.0.0"
            )
        ).rejects.toThrow("Invalid snapshot reference");
    });

    it.each([
        ['import "https://";', {}],
        ['import "example-package";', { "example-package": "https://" }],
    ])("rejects malformed browser URLs in %s", async (source, mappings) => {
        const files = { "index.ts": source };
        await expect(ResolveDependenciesAsync(document({ files, imports: mappings }), files, async () => "1.0.0")).rejects.toThrow("valid absolute browser URL");
    });

    it("does not resolve a runtime import to a declaration-only file", async () => {
        const source = 'import "./globals.d.ts";';
        const modules = { "index.ts": source };
        const doc = document({ files: { ...modules, "globals.d.ts": "declare const version: string;" } });
        await expect(ResolveDependenciesAsync(doc, modules, async () => "1.0.0")).rejects.toThrow("Unresolved local import './globals.d.ts'");
    });

    it("returns compiled modules, source maps, and the resolution snapshot", async () => {
        const compiler: IModuleCompiler = {
            compileAsync: async () => ({
                modules: { "index.ts": 'import { Scene } from "@babylonjs/core";' },
                sourceMaps: { "index.ts": '{"version":3}' },
            }),
            dispose: () => {},
        };
        const service = new ResolverService(compiler, async () => "1.0.0");

        const source = document();
        const snapshot = await service.createSnapshotAsync(source);

        expect(snapshot.sourceMaps?.["index.ts"]).toBe('{"version":3}');
        expect(snapshot.resolution.policyVersion).toBe(2);
        expect(snapshot.importMap["@babylonjs/core"]).toContain("/v9.38.0/");
        snapshot.framework.version = "9.0.0";
        expect(source.framework.version).toBe("9.38.0");
    });

    it("maps compiler failures to the compile phase", async () => {
        const compiler: IModuleCompiler = {
            compileAsync: async () => {
                throw { message: "Unexpected token", file: "index.ts", line: 2, column: 4 };
            },
            dispose: () => {},
        };
        const service = new ResolverService(compiler, async () => "1.0.0");

        await expect(service.createSnapshotAsync(document())).rejects.toEqual(
            expect.objectContaining({ phase: "compile", message: "Unexpected token", file: "index.ts", line: 2, column: 4 })
        );
    });

    it("rejects an entry that is not present in the compiled modules", async () => {
        const service = new ResolverService({
            compileAsync: async () => ({ modules: { "helper.ts": "" }, sourceMaps: {} }),
            dispose: () => {},
        });
        await expect(service.createSnapshotAsync(document())).rejects.toMatchObject({
            phase: "compile",
            file: "index.ts",
            message: expect.stringContaining("did not compile to an executable module"),
        });
    });

    it("rejects cancellation after compilation without resolving dependencies", async () => {
        const controller = new AbortController();
        const source = 'import "example-package";';
        const resolveVersion = vi.fn(async () => "1.0.0");
        const service = new ResolverService(
            {
                compileAsync: async () => {
                    controller.abort(new Error("Run superseded"));
                    return { modules: { "index.ts": source }, sourceMaps: {} };
                },
                dispose: () => {},
            },
            resolveVersion
        );
        await expect(service.createSnapshotAsync(document(), controller.signal)).rejects.toMatchObject({ phase: "compile", message: "Run superseded" });
        expect(resolveVersion).not.toHaveBeenCalled();
    });

    it("rejects cancellation immediately before returning a resolved snapshot", async () => {
        const controller = new AbortController();
        const source = 'import "example-package";';
        const service = new ResolverService(
            {
                compileAsync: async () => ({ modules: { "index.ts": source }, sourceMaps: {} }),
                dispose: () => {},
            },
            async () => {
                controller.abort(new Error("Run superseded"));
                return "1.0.0";
            }
        );
        await expect(service.createSnapshotAsync(document(), controller.signal)).rejects.toMatchObject({ phase: "resolve", message: "Run superseded" });
    });

    it("keeps the message and source position returned by the worker", async () => {
        class MockWorker {
            public onmessage?: (event: MessageEvent) => void;

            public postMessage({ id }: { id: number }): void {
                this.onmessage?.(new MessageEvent("message", { data: { id, error: { message: "Unexpected token", file: "index.ts", line: 2, column: 4 } } }));
            }

            public terminate(): void {}
        }
        vi.stubGlobal("Worker", MockWorker);
        const service = new ResolverService(CreateWorkerCompiler());
        try {
            await expect(service.createSnapshotAsync(document())).rejects.toMatchObject({
                phase: "compile",
                message: "Unexpected token",
                file: "index.ts",
                line: 2,
                column: 4,
            });
        } finally {
            service.dispose();
            vi.unstubAllGlobals();
        }
    });

    it("rejects requests promptly after a worker startup failure", async () => {
        let reportError: (() => void) | undefined;
        const postMessage = vi.fn();
        const terminate = vi.fn();
        class MockWorker {
            public constructor() {
                reportError = () => this.onerror?.({ message: "Worker script failed to load" });
            }
            public onerror?: (event: Pick<ErrorEvent, "message">) => void;
            public postMessage = postMessage;
            public terminate = terminate;
        }
        vi.stubGlobal("Worker", MockWorker);
        const service = new ResolverService(CreateWorkerCompiler());
        try {
            reportError?.();
            await expect(service.createSnapshotAsync(document())).rejects.toMatchObject({ phase: "compile", message: "Worker script failed to load" });
            expect(postMessage).not.toHaveBeenCalled();
            expect(terminate).toHaveBeenCalledOnce();
        } finally {
            service.dispose();
            vi.unstubAllGlobals();
        }
    });
});
