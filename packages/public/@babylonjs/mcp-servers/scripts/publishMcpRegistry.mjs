import { createHash } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NpmRegistryUrl, validateMcpRegistryMetadata } from "./validateMcpRegistryMetadata.mjs";

export const McpPublisherVersion = "1.8.1";
export const McpRegistryDomain = "babylonjs.com";
export const McpRegistryUrl = "https://registry.modelcontextprotocol.io";

const PublisherChecksums = {
    "darwin-amd64": "88126981225e7714fcc6b7a10cdba4a80ae5901e9740a8c06d0d5195c8bc294c",
    "darwin-arm64": "e45e520892460732a4bdf37255576415d4a53ec171f8b913faf15bb1aef7cb77",
    "linux-amd64": "a06c9096dcb9727c13555b6be26c7effa707b01f06a4c561ba7a3635443cf2cc",
    "linux-arm64": "8dd75a6cf6845688b5d4e46df58d3ca26d5c8d233bb0626606e1db82c5e883e4",
};

const ScriptDirectory = dirname(fileURLToPath(import.meta.url));
const DefaultRepositoryRoot = resolve(ScriptDirectory, "../../../../..");

export const runCommand = (command, args, options = {}) => {
    const result = spawnSync(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        input: options.input,
        shell: false,
        stdio: [options.input ? "pipe" : "inherit", "inherit", "inherit"],
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`${command} exited with status ${result.status}`);
    }
};

export const getPublisherPlatform = (platform = process.platform, arch = process.arch) => {
    const architecture = arch === "x64" ? "amd64" : arch;
    const checksum = PublisherChecksums[`${platform}-${architecture}`];
    if (!checksum) {
        throw new Error(`mcp-publisher ${McpPublisherVersion} is not configured for ${platform}/${arch}`);
    }
    return { architecture, checksum, platform };
};

const getInstallationDirectory = (installationRoot, { platform, architecture }) => resolve(installationRoot, McpPublisherVersion, `${platform}-${architecture}`);

/**
 * Downloads the pinned mcp-publisher release and extracts it only after its SHA-256 matches the pinned checksum.
 * The verified archive is streamed into tar, so unverified network data never reaches the file system.
 */
export const downloadMcpPublisher = async ({ installationRoot, publisherPlatform = getPublisherPlatform(), fetchImpl = fetch, run = runCommand }) => {
    const { architecture, checksum, platform } = publisherPlatform;
    const archiveName = `mcp-publisher_${platform}_${architecture}.tar.gz`;
    const downloadUrl = `https://github.com/modelcontextprotocol/registry/releases/download/v${McpPublisherVersion}/${archiveName}`;

    const response = await fetchImpl(downloadUrl);
    if (!response.ok) {
        throw new Error(`Failed to download ${downloadUrl}: ${response.status} ${response.statusText}`);
    }

    const archive = Buffer.from(await response.arrayBuffer());
    const actualChecksum = createHash("sha256").update(archive).digest("hex");
    if (actualChecksum !== checksum) {
        throw new Error(`Checksum mismatch for ${archiveName}: expected ${checksum}, received ${actualChecksum}`);
    }

    const installationDirectory = getInstallationDirectory(installationRoot, publisherPlatform);
    const publisherPath = resolve(installationDirectory, "mcp-publisher");
    await mkdir(installationDirectory, { recursive: true });
    run("tar", ["-xzf", "-", "-C", installationDirectory, "mcp-publisher"], { input: archive });
    await chmod(publisherPath, 0o755);
    return publisherPath;
};

const projectServer = (server) => ({
    name: server.name,
    version: server.version,
    title: server.title ?? null,
    description: server.description,
    websiteUrl: server.websiteUrl ?? null,
    repository: server.repository ? { url: server.repository.url, source: server.repository.source, subfolder: server.repository.subfolder ?? null } : null,
    packages: (server.packages ?? []).map((entry) => ({
        registryType: entry.registryType,
        registryBaseUrl: entry.registryBaseUrl ?? (entry.registryType === "npm" ? NpmRegistryUrl : null),
        identifier: entry.identifier,
        version: entry.version,
        transport: entry.transport?.type ?? null,
    })),
});

/**
 * Determines whether a server version still needs publishing. Registry versions are immutable, so an
 * already-published version is skipped only when its metadata matches the local manifest.
 * @returns "missing" when the version must be published, "published" when an identical version exists
 */
export const getMcpRegistryPublicationState = async (serverJson, fetchImpl = fetch) => {
    const url = `${McpRegistryUrl}/v0.1/servers/${encodeURIComponent(serverJson.name)}/versions/${encodeURIComponent(serverJson.version)}`;
    const response = await fetchImpl(url);
    if (response.status === 404) {
        return "missing";
    }
    if (!response.ok) {
        throw new Error(`Failed to query ${url}: ${response.status} ${response.statusText}`);
    }

    const published = (await response.json())?.server;
    if (JSON.stringify(projectServer(published ?? {})) !== JSON.stringify(projectServer(serverJson))) {
        throw new Error(`${serverJson.name}@${serverJson.version} is already published with different metadata; registry versions are immutable`);
    }
    return "published";
};

export const createMcpRegistryPublishCommands = (repositoryRoot, publisherPath, privateKey, packageDirectories) => [
    {
        command: publisherPath,
        args: ["login", "dns", "--domain", McpRegistryDomain, "--private-key", privateKey],
        cwd: repositoryRoot,
    },
    ...packageDirectories.map((cwd) => ({
        command: publisherPath,
        args: ["publish"],
        cwd,
    })),
];

export const formatPublishCommand = ({ command, args, cwd }) => {
    const safeArgs = args.map((argument, index) => (args[index - 1] === "--private-key" ? "<redacted>" : argument));
    return `(cd ${cwd} && ${[command, ...safeArgs].join(" ")})`;
};

export const publishMcpRegistry = async ({
    dryRun = false,
    repositoryRoot = DefaultRepositoryRoot,
    env = process.env,
    fetchImpl = fetch,
    run = runCommand,
    publisherPlatform = getPublisherPlatform(),
    installationRoot = resolve(repositoryRoot, ".build", "mcp-publisher"),
    log = console.log,
} = {}) => {
    const entries = await validateMcpRegistryMetadata(repositoryRoot);
    const pendingDirectories = [];
    for (const { directoryName, serverJson } of entries) {
        if ((await getMcpRegistryPublicationState(serverJson, fetchImpl)) === "published") {
            log(`Skipping ${serverJson.name}@${serverJson.version}: already published with matching metadata.`);
        } else {
            pendingDirectories.push(resolve(repositoryRoot, "packages/public/@babylonjs", directoryName));
        }
    }

    if (pendingDirectories.length === 0) {
        log("All MCP Registry entries are already published.");
        return;
    }

    if (dryRun) {
        const publisherPath = resolve(getInstallationDirectory(installationRoot, publisherPlatform), "mcp-publisher");
        log(`Dry run: mcp-publisher v${McpPublisherVersion} would execute:`);
        for (const command of createMcpRegistryPublishCommands(repositoryRoot, publisherPath, "<MCP_PRIVATE_KEY>", pendingDirectories)) {
            log(formatPublishCommand(command));
        }
        return;
    }

    const privateKey = env.MCP_PRIVATE_KEY;
    if (!privateKey) {
        throw new Error("MCP_PRIVATE_KEY is required to publish MCP Registry entries");
    }

    const publisherPath = await downloadMcpPublisher({ installationRoot, publisherPlatform, fetchImpl, run });
    for (const command of createMcpRegistryPublishCommands(repositoryRoot, publisherPath, privateKey, pendingDirectories)) {
        run(command.command, command.args, { cwd: command.cwd });
    }
};

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
    try {
        await publishMcpRegistry({ dryRun: process.argv.includes("--dry-run") });
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
