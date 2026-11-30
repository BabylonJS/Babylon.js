import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
    createMcpRegistryPublishCommands,
    formatPublishCommand,
    getMcpRegistryPackageDirectories,
    McpPublisherVersion,
    McpRegistryDomain,
} from "../../../../public/@babylonjs/mcp-servers/scripts/publishMcpRegistry.mjs";

describe("MCP Registry publishing", () => {
    it("pins the publisher and authenticates with DNS before publishing all seven manifests", () => {
        const repositoryRoot = resolve("repository");
        const publisherPath = resolve("publisher", `mcp-publisher-${McpPublisherVersion}`);
        const commands = createMcpRegistryPublishCommands(repositoryRoot, publisherPath, "private-key");

        expect(McpPublisherVersion).toBe("1.8.1");
        expect(commands[0]).toEqual({
            command: publisherPath,
            args: ["login", "dns", "--domain", McpRegistryDomain, "--private-key", "private-key"],
            cwd: repositoryRoot,
        });
        expect(commands.slice(1)).toEqual(
            getMcpRegistryPackageDirectories(repositoryRoot).map((cwd) => ({
                command: publisherPath,
                args: ["publish"],
                cwd,
            }))
        );
        expect(commands).toHaveLength(8);
    });

    it("never renders the private key in dry-run output", () => {
        const renderedCommand = formatPublishCommand({
            command: "mcp-publisher",
            args: ["login", "dns", "--domain", "babylonjs.com", "--private-key", "secret-value"],
            cwd: "repository",
        });

        expect(renderedCommand).toContain("--private-key <redacted>");
        expect(renderedCommand).not.toContain("secret-value");
    });
});
