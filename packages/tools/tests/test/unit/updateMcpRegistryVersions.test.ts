import { describe, expect, it } from "vitest";

const { synchronizeMcpRegistryManifest } = require("../../../../../scripts/updateMcpRegistryVersions.js") as {
    synchronizeMcpRegistryManifest: (
        packageJson: Record<string, unknown>,
        serverJson: Record<string, unknown>,
        packageJsonPath?: string,
        serverJsonPath?: string
    ) => Record<string, unknown>;
};

describe("MCP registry version synchronization", () => {
    it("updates the top-level version and every package entry version", () => {
        const packageJson = {
            name: "@babylonjs/nme-mcp-server",
            version: "9.39.0",
        };
        const serverJson = {
            version: "9.38.0",
            packages: [
                {
                    identifier: "@babylonjs/nme-mcp-server",
                    version: "9.38.0",
                    transport: { type: "stdio" },
                },
                {
                    identifier: "@babylonjs/nme-mcp-server",
                    version: "9.37.0",
                    transport: { type: "sse" },
                },
                {
                    identifier: "some-other-package",
                    version: "9.38.0",
                },
            ],
        };

        synchronizeMcpRegistryManifest(packageJson, serverJson);

        expect(serverJson).toEqual({
            version: "9.39.0",
            packages: [
                {
                    identifier: "@babylonjs/nme-mcp-server",
                    version: "9.39.0",
                    transport: { type: "stdio" },
                },
                {
                    identifier: "@babylonjs/nme-mcp-server",
                    version: "9.39.0",
                    transport: { type: "sse" },
                },
                {
                    identifier: "some-other-package",
                    version: "9.39.0",
                },
            ],
        });
    });

    it.each([
        {
            label: "top-level version",
            serverJson: { packages: [{ identifier: "@babylonjs/nme-mcp-server", version: "9.38.0" }] },
            message: "Malformed manifest registry/server.json: expected a top-level version",
        },
        {
            label: "packages array",
            serverJson: { version: "9.38.0", packages: {} },
            message: "Malformed manifest registry/server.json: expected a packages array",
        },
        {
            label: "package entry version",
            serverJson: { version: "9.38.0", packages: [{ identifier: "@babylonjs/nme-mcp-server" }] },
            message: "Malformed manifest registry/server.json: expected a version for every package entry",
        },
    ])("fails explicitly for a malformed $label", ({ serverJson, message }) => {
        expect(() => synchronizeMcpRegistryManifest({ name: "@babylonjs/nme-mcp-server", version: "9.39.0" }, serverJson, "registry/package.json", "registry/server.json")).toThrow(
            message
        );
    });

    it("fails when the expected adjacent package entry is missing", () => {
        expect(() =>
            synchronizeMcpRegistryManifest(
                { name: "@babylonjs/nme-mcp-server", version: "9.39.0" },
                {
                    version: "9.38.0",
                    packages: [{ identifier: "@babylonjs/nge-mcp-server", version: "9.38.0" }],
                },
                "registry/package.json",
                "registry/server.json"
            )
        ).toThrow("Malformed manifest registry/server.json: missing package entry for @babylonjs/nme-mcp-server");
    });
});
