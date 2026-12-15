import { describe, expect, it } from "vitest";

import {
    discoverStandaloneMcpPackages,
    ExpectedMcpServerCount,
    validateMcpRegistryEntries,
    validateMcpRegistryMetadata,
} from "../../../../public/@babylonjs/mcp-servers/scripts/validateMcpRegistryMetadata.mjs";

type RegistryEntry = Awaited<ReturnType<typeof discoverStandaloneMcpPackages>>[number];

const cloneEntries = (entries: RegistryEntry[]): RegistryEntry[] => structuredClone(entries);

describe("MCP registry metadata validation", () => {
    it("discovers and validates exactly the seven standalone MCP packages", async () => {
        const entries = await validateMcpRegistryMetadata();

        expect(entries).toHaveLength(ExpectedMcpServerCount);
        expect(entries.map(({ directoryName }) => directoryName)).toEqual([
            "flow-graph-mcp-server",
            "gui-mcp-server",
            "nge-mcp-server",
            "nme-mcp-server",
            "npe-mcp-server",
            "nrge-mcp-server",
            "smart-filters-mcp-server",
        ]);
    });

    it("validates server.json against the pinned official schema", async () => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages());
        entries[0].serverJson.description = "";

        await expect(validateMcpRegistryEntries(entries)).rejects.toThrow("/description must NOT have fewer than 1 characters");
    });

    it("includes the nested property path in schema errors", async () => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages());
        entries[0].serverJson.icons = [{ src: "not-a-uri" }];

        await expect(validateMcpRegistryEntries(entries)).rejects.toThrow('/icons/0/src must match format "uri"');
    });

    it.each([
        [
            "catalog package name",
            (entry: RegistryEntry) => {
                entry.packageJson.name = "@babylonjs/wrong";
                entry.serverJson.packages[0].identifier = "@babylonjs/wrong";
            },
            "package.json name",
        ],
        [
            "catalog registry name",
            (entry: RegistryEntry) => {
                entry.packageJson.mcpName = "com.babylonjs/wrong";
                entry.serverJson.name = "com.babylonjs/wrong";
            },
            "server.json name",
        ],
        ["mcpName/name equality", (entry: RegistryEntry) => (entry.packageJson.mcpName = "com.example/wrong"), "package.json mcpName"],
        ["npm identifier/package name equality", (entry: RegistryEntry) => (entry.serverJson.packages[0].identifier = "@example/wrong"), "package identifier"],
        ["server version equality", (entry: RegistryEntry) => (entry.serverJson.version = "0.0.0"), "server version"],
        ["package-entry version equality", (entry: RegistryEntry) => (entry.serverJson.packages[0].version = "0.0.0"), "server package version"],
        ["npm registry type", (entry: RegistryEntry) => (entry.serverJson.packages[0].registryType = "pypi"), "registryType"],
        ["npm registry URL", (entry: RegistryEntry) => (entry.serverJson.packages[0].registryBaseUrl = "https://example.com"), "registryBaseUrl"],
        ["stdio transport", (entry: RegistryEntry) => (entry.serverJson.packages[0].transport.type = "sse"), "transport"],
        ["pinned schema URL", (entry: RegistryEntry) => (entry.serverJson.$schema = "https://example.com/schema.json"), "$schema"],
    ])("rejects invalid %s", async (_label, mutate, expectedMessage) => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages());
        mutate(entries[0]);

        await expect(validateMcpRegistryEntries(entries)).rejects.toThrow(expectedMessage);
    });

    it("requires the standalone bin to be distinct from the aggregate bin", async () => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages());
        entries[0].packageJson.bin = { "babylonjs-flow-graph-mcp-server": "dist/flow-graph-mcp-server.js" };

        await expect(validateMcpRegistryEntries(entries)).rejects.toThrow("package.json bin");
    });

    it.each([
        ["a null server manifest", (entry: RegistryEntry) => (entry.serverJson = null as never), "flow-graph-mcp-server/server.json must contain a JSON object"],
        ["a null package entry", (entry: RegistryEntry) => (entry.serverJson.packages = [null as never]), "flow-graph-mcp-server/server.json package entry must be a JSON object"],
    ])("reports %s with its file name instead of a TypeError", async (_label, mutate, expectedMessage) => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages());
        mutate(entries[0]);

        const error = await validateMcpRegistryEntries(entries).catch((caught: Error) => caught);
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(TypeError);
        expect((error as Error).message).toContain(expectedMessage);
        expect((error as Error).message).toContain("does not match");
    });

    it("requires exactly one npm package entry", async () => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages());
        entries[0].serverJson.packages = [];

        await expect(validateMcpRegistryEntries(entries)).rejects.toThrow("exactly one package entry");
    });

    it("rejects unexpected package counts and duplicate identities", async () => {
        const entries = cloneEntries(await discoverStandaloneMcpPackages()).slice(0, ExpectedMcpServerCount - 1);
        entries[1].packageJson.name = entries[0].packageJson.name;
        entries[1].packageJson.mcpName = entries[0].packageJson.mcpName;
        entries[1].serverJson.name = entries[0].serverJson.name;
        entries[1].serverJson.packages[0].identifier = entries[0].serverJson.packages[0].identifier;

        await expect(validateMcpRegistryEntries(entries)).rejects.toThrow(/Expected 7.*shared by/s);
    });
});
