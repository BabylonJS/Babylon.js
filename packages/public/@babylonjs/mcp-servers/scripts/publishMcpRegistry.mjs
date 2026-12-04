import { createHash } from "node:crypto";
import { chmod, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { validateMcpRegistryMetadata } from "./validateMcpRegistryMetadata.mjs";

export const McpPublisherVersion = "1.8.16";
export const McpRegistryDomain = "babylonjs.com";
export const McpRegistryUrl = "https://registry.modelcontextprotocol.io";

const PublisherChecksums = {
    "darwin-amd64": "436db8b8da772d833307352652e8d47eebe33f76e5e56e52cba8c3bb45fe9bb0",
    "darwin-arm64": "5193b2c55627027cbda652ae8577aa3221fcff9ad743a011f830e81f361fa061",
    "linux-amd64": "6e2f799550cf843c6fd3350498d56cc49be3dc0af1e6237eb0e6435c7a9d5c05",
    "linux-arm64": "5a967e51a24389b496f65e02fc9ce6bb187763c1de59e37a8f3018323e295a6a",
};

const ScriptDirectory = dirname(fileURLToPath(import.meta.url));
const DefaultRepositoryRoot = resolve(ScriptDirectory, "../../../../..");
const PrivateKeyVariable = "MCP_PRIVATE_KEY";

export const McpRegistryPublishUsage = `Usage: publishMcpRegistry.mjs [--dry-run]

Publishes the standalone Babylon.js MCP servers to the MCP Registry. Versions already published
with identical metadata are skipped, so a partially completed run can be retried.

Options:
  --dry-run   Validate manifests, query the registry, and print the commands without publishing
  --help, -h  Show this message
`;

/**
 * Parses command-line options strictly so a typo can never fall through to a real publication.
 */
export const parsePublishArguments = (argv) => {
    const options = { dryRun: false, help: false };
    for (const argument of argv) {
        if (argument === "--dry-run") {
            options.dryRun = true;
        } else if (argument === "--help" || argument === "-h") {
            options.help = true;
        } else {
            throw new Error(`Unsupported argument: ${argument}\n\n${McpRegistryPublishUsage}`);
        }
    }
    return options;
};

/**
 * Returns a copy of the environment without the registry signing key, for subprocesses that do not need it.
 */
export const withoutPrivateKey = (env) => {
    const { [PrivateKeyVariable]: _privateKey, ...rest } = env;
    return rest;
};

export const runCommand = (command, args, options = {}) => {
    const result = spawnSync(command, args, {
        cwd: options.cwd,
        env: options.env ?? withoutPrivateKey(process.env),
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
export const downloadMcpPublisher = async ({ installationRoot, publisherPlatform = getPublisherPlatform(), fetchImpl = fetch, run = runCommand, env = process.env }) => {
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
    run("tar", ["-xzf", "-", "-C", installationDirectory, "mcp-publisher"], { input: archive, env: withoutPrivateKey(env) });
    await chmod(publisherPath, 0o755);
    return publisherPath;
};

const canonicalize = (value) => {
    if (Array.isArray(value)) {
        return value.map(canonicalize);
    }
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(
            Object.keys(value)
                .sort()
                .map((key) => [key, canonicalize(value[key])])
        );
    }
    return value;
};

/**
 * Normalizes publisher-controlled server metadata for comparison. Only the schema URL and registry-managed
 * `_meta` keys are ignored; the registry preserves just the publisher-provided `_meta` namespace.
 */
export const normalizeMcpServerMetadata = (server) => {
    if (server === null || typeof server !== "object" || Array.isArray(server)) {
        return null;
    }
    const { $schema: _schema, _meta: meta, ...rest } = server;
    const publisherMetadata = meta?.["io.modelcontextprotocol.registry/publisher-provided"];
    return canonicalize(publisherMetadata === undefined ? rest : { ...rest, _meta: { "io.modelcontextprotocol.registry/publisher-provided": publisherMetadata } });
};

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
    if (JSON.stringify(normalizeMcpServerMetadata(published)) !== JSON.stringify(normalizeMcpServerMetadata(serverJson))) {
        throw new Error(`${serverJson.name}@${serverJson.version} is already published with different metadata; registry versions are immutable`);
    }
    return "published";
};

/**
 * Builds the publisher invocations. The registry signing key is never placed in arguments; only the login
 * command receives it, through its environment.
 */
export const createMcpRegistryPublishCommands = (repositoryRoot, publisherPath, packageDirectories) => [
    {
        command: publisherPath,
        args: ["login", "http", "--domain", McpRegistryDomain],
        cwd: repositoryRoot,
        needsPrivateKey: true,
    },
    ...packageDirectories.map((cwd) => ({
        command: publisherPath,
        args: ["publish"],
        cwd,
        needsPrivateKey: false,
    })),
];

export const formatPublishCommand = ({ command, args, cwd, needsPrivateKey }) =>
    `(cd ${cwd} && ${needsPrivateKey ? `${PrivateKeyVariable}=<secret> ` : ""}${[command, ...args].join(" ")})`;

/**
 * Publishes every pending standalone MCP server manifest. Injectable dependencies keep the flow testable.
 * @param {{
 *   dryRun?: boolean,
 *   repositoryRoot?: string,
 *   env?: Record<string, string | undefined>,
 *   fetchImpl?: typeof fetch,
 *   run?: (command: string, args: string[], options?: { cwd?: string, env?: Record<string, string | undefined>, input?: Buffer }) => void,
 *   publisherPlatform?: { platform: string, architecture: string, checksum: string },
 *   installationRoot?: string,
 *   log?: (message: string) => void,
 * }} [options]
 */
export const publishMcpRegistry = async ({
    dryRun = false,
    repositoryRoot = DefaultRepositoryRoot,
    env = process.env,
    fetchImpl = fetch,
    run = runCommand,
    publisherPlatform,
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
        log(`Dry run: mcp-publisher v${McpPublisherVersion} would execute:`);
        for (const command of createMcpRegistryPublishCommands(repositoryRoot, "mcp-publisher", pendingDirectories)) {
            log(formatPublishCommand(command));
        }
        return;
    }

    const privateKey = env[PrivateKeyVariable];
    if (!privateKey) {
        throw new Error(`${PrivateKeyVariable} is required to publish MCP Registry entries`);
    }

    const publisherPath = await downloadMcpPublisher({ installationRoot, publisherPlatform: publisherPlatform ?? getPublisherPlatform(), fetchImpl, run, env });
    const publicEnv = withoutPrivateKey(env);
    for (const command of createMcpRegistryPublishCommands(repositoryRoot, publisherPath, pendingDirectories)) {
        run(command.command, command.args, { cwd: command.cwd, env: command.needsPrivateKey ? { ...publicEnv, [PrivateKeyVariable]: privateKey } : publicEnv });
    }
};

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
    try {
        const options = parsePublishArguments(process.argv.slice(2));
        if (options.help) {
            console.log(McpRegistryPublishUsage);
        } else {
            await publishMcpRegistry({ dryRun: options.dryRun });
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
