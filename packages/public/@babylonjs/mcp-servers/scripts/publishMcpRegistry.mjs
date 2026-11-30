import { createHash } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mcpServerCatalog } from "./mcpServerCatalog.mjs";

export const McpPublisherVersion = "1.8.1";
export const McpRegistryDomain = "babylonjs.com";

const PublisherChecksums = {
    "darwin-amd64": "88126981225e7714fcc6b7a10cdba4a80ae5901e9740a8c06d0d5195c8bc294c",
    "darwin-arm64": "e45e520892460732a4bdf37255576415d4a53ec171f8b913faf15bb1aef7cb77",
    "linux-amd64": "a06c9096dcb9727c13555b6be26c7effa707b01f06a4c561ba7a3635443cf2cc",
    "linux-arm64": "8dd75a6cf6845688b5d4e46df58d3ca26d5c8d233bb0626606e1db82c5e883e4",
};

const ScriptDirectory = dirname(fileURLToPath(import.meta.url));
const DefaultRepositoryRoot = resolve(ScriptDirectory, "../../../../..");

const runCommand = (command, args, options = {}) => {
    const result = spawnSync(command, args, {
        cwd: options.cwd,
        env: options.env ?? process.env,
        shell: false,
        stdio: "inherit",
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`${command} exited with status ${result.status}`);
    }
};

const getPublisherPlatform = () => {
    const architecture = process.arch === "x64" ? "amd64" : process.arch;
    const key = `${process.platform}-${architecture}`;
    const checksum = PublisherChecksums[key];
    if (!checksum) {
        throw new Error(`mcp-publisher ${McpPublisherVersion} is not configured for ${process.platform}/${process.arch}`);
    }
    return { architecture, checksum, platform: process.platform };
};

const downloadPublisher = async (repositoryRoot) => {
    const { architecture, checksum, platform } = getPublisherPlatform();
    const installationDirectory = resolve(repositoryRoot, ".build", "mcp-publisher", McpPublisherVersion, `${platform}-${architecture}`);
    const publisherPath = resolve(installationDirectory, "mcp-publisher");
    const archiveName = `mcp-publisher_${platform}_${architecture}.tar.gz`;
    const archivePath = resolve(installationDirectory, archiveName);
    const downloadUrl = `https://github.com/modelcontextprotocol/registry/releases/download/v${McpPublisherVersion}/${archiveName}`;

    await mkdir(installationDirectory, { recursive: true });
    const response = await fetch(downloadUrl);
    if (!response.ok) {
        throw new Error(`Failed to download ${downloadUrl}: ${response.status} ${response.statusText}`);
    }

    const archive = Buffer.from(await response.arrayBuffer());
    const actualChecksum = createHash("sha256").update(archive).digest("hex");
    if (actualChecksum !== checksum) {
        throw new Error(`Checksum mismatch for ${archiveName}: expected ${checksum}, received ${actualChecksum}`);
    }

    await writeFile(archivePath, archive);
    runCommand("tar", ["-xzf", archivePath, "-C", installationDirectory]);
    await chmod(publisherPath, 0o755);
    return publisherPath;
};

export const getMcpRegistryPackageDirectories = (repositoryRoot = DefaultRepositoryRoot) =>
    mcpServerCatalog.map(({ publicPackageName }) => resolve(repositoryRoot, "packages/public/@babylonjs", publicPackageName.replace("@babylonjs/", "")));

export const createMcpRegistryPublishCommands = (repositoryRoot, publisherPath, privateKey) => [
    {
        command: publisherPath,
        args: ["login", "dns", "--domain", McpRegistryDomain, "--private-key", privateKey],
        cwd: repositoryRoot,
    },
    ...getMcpRegistryPackageDirectories(repositoryRoot).map((cwd) => ({
        command: publisherPath,
        args: ["publish"],
        cwd,
    })),
];

export const formatPublishCommand = ({ command, args, cwd }) => {
    const safeArgs = args.map((argument, index) => (args[index - 1] === "--private-key" ? "<redacted>" : argument));
    return `(cd ${cwd} && ${[command, ...safeArgs].join(" ")})`;
};

export const publishMcpRegistry = async ({ dryRun = false, repositoryRoot = DefaultRepositoryRoot } = {}) => {
    const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
    runCommand(npmCommand, ["run", "validate:mcp-registry"], { cwd: repositoryRoot });

    if (dryRun) {
        const { architecture, platform } = getPublisherPlatform();
        const publisherPath = resolve(repositoryRoot, ".build", "mcp-publisher", McpPublisherVersion, `${platform}-${architecture}`, "mcp-publisher");
        const commands = createMcpRegistryPublishCommands(repositoryRoot, publisherPath, "<MCP_PRIVATE_KEY>");
        console.log(`Dry run: mcp-publisher v${McpPublisherVersion} would execute:`);
        for (const command of commands) {
            console.log(formatPublishCommand(command));
        }
        return;
    }

    const privateKey = process.env.MCP_PRIVATE_KEY;
    if (!privateKey) {
        throw new Error("MCP_PRIVATE_KEY is required to publish MCP Registry entries");
    }

    const publisherPath = await downloadPublisher(repositoryRoot);
    const commands = createMcpRegistryPublishCommands(repositoryRoot, publisherPath, privateKey);
    for (const command of commands) {
        runCommand(command.command, command.args, { cwd: command.cwd });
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
