import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { discoverStandaloneMcpPackages } from "../../../../public/@babylonjs/mcp-servers/scripts/validateMcpRegistryMetadata.mjs";
import {
    createMcpRegistryPublishCommands,
    downloadMcpPublisher,
    formatPublishCommand,
    getMcpRegistryPublicationState,
    McpPublisherVersion,
    McpRegistryDomain,
    publishMcpRegistry,
} from "../../../../public/@babylonjs/mcp-servers/scripts/publishMcpRegistry.mjs";

const archive = Buffer.from("fake mcp-publisher archive");
const matchingPlatform = { platform: "linux", architecture: "amd64", checksum: createHash("sha256").update(archive).digest("hex") };

const binaryResponse = (body: Buffer) => new Response(body, { status: 200 });
const jsonResponse = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const notFound = () => new Response("not found", { status: 404, statusText: "Not Found" });
const isPublisherDownload = (url: string) => new URL(url).hostname === "github.com";

const temporaryDirectories: string[] = [];
const createTemporaryDirectory = () => {
    const directory = mkdtempSync(join(tmpdir(), "mcp-publisher-"));
    temporaryDirectories.push(directory);
    return directory;
};

// Simulates tar extraction so the success path can chmod the extracted executable.
const fakeRun = vi.fn((command: string, args: string[]) => {
    if (command === "tar") {
        writeFileSync(join(args[args.indexOf("-C") + 1], "mcp-publisher"), "");
    }
});

afterEach(() => {
    fakeRun.mockClear();
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("MCP Registry publisher download", () => {
    it("extracts the archive from verified bytes without writing the download to disk", async () => {
        const installationRoot = createTemporaryDirectory();
        const publisherPath = await downloadMcpPublisher({
            installationRoot,
            publisherPlatform: matchingPlatform,
            fetchImpl: async () => binaryResponse(archive),
            run: fakeRun,
        });

        expect(publisherPath).toBe(resolve(installationRoot, McpPublisherVersion, "linux-amd64", "mcp-publisher"));
        expect(fakeRun).toHaveBeenCalledTimes(1);
        expect(fakeRun).toHaveBeenCalledWith("tar", ["-xzf", "-", "-C", resolve(installationRoot, McpPublisherVersion, "linux-amd64"), "mcp-publisher"], { input: archive });
    });

    it("rejects a checksum mismatch before extraction", async () => {
        await expect(
            downloadMcpPublisher({
                installationRoot: createTemporaryDirectory(),
                publisherPlatform: { ...matchingPlatform, checksum: "0".repeat(64) },
                fetchImpl: async () => binaryResponse(archive),
                run: fakeRun,
            })
        ).rejects.toThrow("Checksum mismatch");
        expect(fakeRun).not.toHaveBeenCalled();
    });

    it("rejects an HTTP failure before extraction", async () => {
        await expect(
            downloadMcpPublisher({
                installationRoot: createTemporaryDirectory(),
                publisherPlatform: matchingPlatform,
                fetchImpl: async () => new Response("", { status: 503, statusText: "Service Unavailable" }),
                run: fakeRun,
            })
        ).rejects.toThrow("503");
        expect(fakeRun).not.toHaveBeenCalled();
    });
});

describe("MCP Registry publication", () => {
    const publish = (fetchImpl: (url: string) => Promise<Response>) =>
        publishMcpRegistry({
            env: { MCP_PRIVATE_KEY: "private-key" },
            fetchImpl: fetchImpl as typeof fetch,
            run: fakeRun,
            publisherPlatform: matchingPlatform,
            installationRoot: createTemporaryDirectory(),
            log: () => {},
        });

    it("does not log in or publish when the publisher download fails", async () => {
        await expect(publish(async (url) => (isPublisherDownload(url) ? binaryResponse(Buffer.from("tampered")) : notFound()))).rejects.toThrow("Checksum mismatch");
        expect(fakeRun).not.toHaveBeenCalled();
    });

    it("resumes a partially published release by skipping identical versions", async () => {
        const [published, ...remaining] = await discoverStandaloneMcpPackages();
        await publish(async (url) => {
            if (isPublisherDownload(url)) {
                return binaryResponse(archive);
            }
            return url.includes(encodeURIComponent(published.serverJson.name)) ? jsonResponse({ server: published.serverJson }) : notFound();
        });

        const publisherCalls = fakeRun.mock.calls.filter(([command]) => command !== "tar");
        expect(publisherCalls[0][1]).toEqual(["login", "dns", "--domain", McpRegistryDomain, "--private-key", "private-key"]);
        expect(publisherCalls.slice(1).map(([, args, options]) => [args, options.cwd])).toEqual(
            remaining.map(({ directoryName }) => [["publish"], expect.stringContaining(directoryName)])
        );
    });

    it("skips login entirely when every version is already published", async () => {
        const entries = await discoverStandaloneMcpPackages();
        await publish(async (url) => jsonResponse({ server: entries.find(({ serverJson }) => url.includes(encodeURIComponent(serverJson.name)))!.serverJson }));
        expect(fakeRun).not.toHaveBeenCalled();
    });

    it("fails before login when a published version has different metadata", async () => {
        const [entry] = await discoverStandaloneMcpPackages();
        await expect(getMcpRegistryPublicationState(entry.serverJson, async () => jsonResponse({ server: { ...entry.serverJson, description: "Different" } }))).rejects.toThrow(
            "already published with different metadata"
        );
    });

    it("fails when the registry cannot be queried", async () => {
        const [entry] = await discoverStandaloneMcpPackages();
        await expect(getMcpRegistryPublicationState(entry.serverJson, async () => new Response("", { status: 500, statusText: "Internal Server Error" }))).rejects.toThrow("500");
    });
});

describe("MCP Registry publish commands", () => {
    it("authenticates with DNS before publishing each pending manifest", () => {
        const commands = createMcpRegistryPublishCommands("repository", "mcp-publisher", "private-key", ["a", "b"]);

        expect(commands).toEqual([
            { command: "mcp-publisher", args: ["login", "dns", "--domain", McpRegistryDomain, "--private-key", "private-key"], cwd: "repository" },
            { command: "mcp-publisher", args: ["publish"], cwd: "a" },
            { command: "mcp-publisher", args: ["publish"], cwd: "b" },
        ]);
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
