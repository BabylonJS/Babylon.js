import { spawnSync } from "node:child_process";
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
    normalizeMcpServerMetadata,
    parsePublishArguments,
    publishMcpRegistry,
} from "../../../../public/@babylonjs/mcp-servers/scripts/publishMcpRegistry.mjs";

const archive = Buffer.from("fake mcp-publisher archive");
const matchingPlatform = { platform: "linux" as NodeJS.Platform, architecture: "amd64", checksum: createHash("sha256").update(archive).digest("hex") };

const binaryResponse = (body: Buffer) => new Response(new Uint8Array(body), { status: 200 });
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
type RunOptions = { cwd?: string; env?: Record<string, string | undefined>; input?: Buffer };

// Matches the injected runner's signature so the options argument is type-checked.
const fakeRun = vi.fn((command: string, args: string[], _options?: RunOptions) => {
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
        expect(fakeRun).toHaveBeenCalledWith(
            "tar",
            ["-xzf", "-", "-C", resolve(installationRoot, McpPublisherVersion, "linux-amd64"), "mcp-publisher"],
            expect.objectContaining({ input: archive })
        );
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

        const [tarCall, ...publisherCalls] = fakeRun.mock.calls;
        expect(tarCall[0]).toBe("tar");
        expect(tarCall[2]!.env!.MCP_PRIVATE_KEY).toBeUndefined();

        const [loginCall, ...publishCalls] = publisherCalls;
        expect(loginCall[1]).toEqual(["login", "http", "--domain", McpRegistryDomain]);
        expect(loginCall[1]).not.toContain("private-key");
        expect(loginCall[2]!.env!.MCP_PRIVATE_KEY).toBe("private-key");
        expect(publishCalls.map(([, args, options]) => [args, options!.cwd, options!.env!.MCP_PRIVATE_KEY])).toEqual(
            remaining.map(({ directoryName }) => [["publish"], expect.stringContaining(directoryName), undefined])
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

    it("fails when a published version has a different launch configuration", async () => {
        const [entry] = await discoverStandaloneMcpPackages();
        const published = structuredClone(entry.serverJson);
        published.packages[0].packageArguments = [{ type: "positional", value: "--unsafe" }];

        await expect(getMcpRegistryPublicationState(entry.serverJson, async () => jsonResponse({ server: published }))).rejects.toThrow(
            "already published with different metadata"
        );
    });

    it("ignores only the schema URL and registry-managed metadata when comparing", async () => {
        const [entry] = await discoverStandaloneMcpPackages();
        const published = {
            ...structuredClone(entry.serverJson),
            $schema: "https://example.com/other.json",
            _meta: { "io.modelcontextprotocol.registry/official": { status: "active" } },
        };

        expect(normalizeMcpServerMetadata(published)).toEqual(normalizeMcpServerMetadata(entry.serverJson));
        await expect(getMcpRegistryPublicationState(entry.serverJson, async () => jsonResponse({ server: published }))).resolves.toBe("published");
    });

    it("runs read-only paths on platforms without a supported publisher binary", async () => {
        const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
        Object.defineProperty(process, "platform", { value: "win32" });
        const lines: string[] = [];
        try {
            await publishMcpRegistry({ dryRun: true, fetchImpl: (async () => notFound()) as typeof fetch, run: fakeRun, log: (line: string) => lines.push(line) });
        } finally {
            Object.defineProperty(process, "platform", platform);
        }

        expect(fakeRun).not.toHaveBeenCalled();
        expect(lines[1]).toMatch(/ && MCP_PRIVATE_KEY=<secret> mcp-publisher login http --domain babylonjs\.com\)$/);
        expect(lines.slice(2).every((line) => line.endsWith("mcp-publisher publish)"))).toBe(true);
    });

    it("fails when the registry cannot be queried", async () => {
        const [entry] = await discoverStandaloneMcpPackages();
        await expect(getMcpRegistryPublicationState(entry.serverJson, async () => new Response("", { status: 500, statusText: "Internal Server Error" }))).rejects.toThrow("500");
    });
});

describe("MCP Registry publish commands", () => {
    it("authenticates with HTTP before publishing each pending manifest, without the key in arguments", () => {
        const commands = createMcpRegistryPublishCommands("repository", "mcp-publisher", ["a", "b"]);

        expect(commands).toEqual([
            { command: "mcp-publisher", args: ["login", "http", "--domain", McpRegistryDomain], cwd: "repository", needsPrivateKey: true },
            { command: "mcp-publisher", args: ["publish"], cwd: "a", needsPrivateKey: false },
            { command: "mcp-publisher", args: ["publish"], cwd: "b", needsPrivateKey: false },
        ]);
        expect(formatPublishCommand(commands[0])).toBe(`(cd repository && MCP_PRIVATE_KEY=<secret> mcp-publisher login http --domain ${McpRegistryDomain})`);
    });

    it.each([
        [["--dry-run"], { dryRun: true, help: false }],
        [[], { dryRun: false, help: false }],
        [["--help"], { dryRun: false, help: true }],
        [["-h"], { dryRun: false, help: true }],
    ])("parses %j", (argv, expected) => {
        expect(parsePublishArguments(argv)).toEqual(expected);
    });

    it.each([["--dryrun"], ["--dry-run=true"], ["publish"], ["--force"]])("rejects unsupported argument %s before any work", (argument) => {
        expect(() => parsePublishArguments(["--dry-run", argument])).toThrow(`Unsupported argument: ${argument}`);
    });

    it("exits before validation, registry lookups, or login when the CLI receives an unsupported argument", () => {
        const script = resolve(__dirname, "../../../../public/@babylonjs/mcp-servers/scripts/publishMcpRegistry.mjs");
        const result = spawnSync(process.execPath, [script, "--dryrun"], { encoding: "utf8", env: { ...process.env, MCP_PRIVATE_KEY: "private-key" } });

        expect(result.status).toBe(1);
        expect(result.stderr).toContain("Unsupported argument: --dryrun");
        expect(result.stdout).toBe("");
    });
});
