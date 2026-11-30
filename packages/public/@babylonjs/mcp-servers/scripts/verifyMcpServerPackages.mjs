import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mcpServerCatalog } from "./mcpServerCatalog.mjs";
import { withoutPrivateKey } from "./publishMcpRegistry.mjs";

const ScriptDirectory = dirname(fileURLToPath(import.meta.url));
const DefaultRepositoryRoot = resolve(ScriptDirectory, "../../../../..");
const IsWindows = process.platform === "win32";
const NpmCommand = IsWindows ? "npm.cmd" : "npm";
const HandshakeTimeoutMs = 120_000;

const runNpm = (args, cwd) => {
    const result = spawnSync(NpmCommand, args, { cwd, encoding: "utf8", env: withoutPrivateKey(process.env), shell: IsWindows, stdio: ["ignore", "pipe", "inherit"] });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`npm ${args.join(" ")} exited with status ${result.status}`);
    }
    return result.stdout;
};

const readPackedManifest = (tarball) => {
    const result = spawnSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" });
    if (result.status !== 0) {
        throw new Error(`Could not read package.json from ${tarball}`);
    }
    return JSON.parse(result.stdout);
};

/**
 * Starts the packed executable the way an MCP client would (`npm exec` from the tarball) and waits for
 * a successful `initialize` response on stdout.
 */
const verifyInitializeHandshakeAsync = (tarball, binName, cwd) =>
    new Promise((resolvePromise, rejectPromise) => {
        const child = spawn(NpmCommand, ["exec", "--yes", "--package", tarball, "--", binName], {
            cwd,
            env: withoutPrivateKey(process.env),
            shell: IsWindows,
            stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        let settled = false;
        const settle = (error, protocolVersion) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timeout);
            child.kill();
            if (error) {
                rejectPromise(error);
            } else {
                resolvePromise(protocolVersion);
            }
        };
        const timeout = setTimeout(() => settle(new Error(`${binName} did not answer initialize within ${HandshakeTimeoutMs} ms. stderr: ${stderr}`)), HandshakeTimeoutMs);

        child.stdout.on("data", (chunk) => {
            stdout += chunk;
            for (const line of stdout.split(/\r?\n/u)) {
                try {
                    const message = JSON.parse(line);
                    if (message.id === 1 && message.result?.protocolVersion) {
                        settle(undefined, message.result.protocolVersion);
                        return;
                    }
                } catch {
                    // Ignore partial or non-JSON lines.
                }
            }
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        child.on("error", (error) => settle(error));
        child.on("exit", (code) => settle(new Error(`${binName} exited with code ${code} before answering initialize. stderr: ${stderr}`)));
        child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "babylonjs-release-check", version: "1.0.0" } } })}\n`
        );
    });

/**
 * Packs every standalone MCP server package and verifies the tarball contents, `mcpName`, bin, and a live
 * MCP `initialize` handshake. Run before npm publication so a broken package fails the release before any
 * workspace is published.
 */
export const verifyMcpServerPackagesAsync = async ({ repositoryRoot = DefaultRepositoryRoot, servers = mcpServerCatalog, log = console.log } = {}) => {
    const workDirectory = await mkdtemp(join(tmpdir(), "babylonjs-mcp-packages-"));
    try {
        for (const server of servers) {
            const stdout = runNpm(["pack", "-w", server.publicPackageName, "--pack-destination", workDirectory, "--json"], repositoryRoot);
            const [packResult] = JSON.parse(stdout.slice(stdout.indexOf("[")));
            const tarball = join(workDirectory, packResult.filename);
            const packedFiles = new Set(packResult.files.map(({ path }) => path));
            for (const requiredFile of [`dist/${server.outputName}`, "package.json", "server.json", "README.md"]) {
                if (!packedFiles.has(requiredFile)) {
                    throw new Error(`${server.publicPackageName} tarball is missing ${requiredFile}`);
                }
            }

            const manifest = readPackedManifest(tarball);
            const expectedBin = JSON.stringify({ [server.standaloneBinName]: `dist/${server.outputName}` });
            if (manifest.mcpName !== server.registryName || JSON.stringify(manifest.bin) !== expectedBin) {
                throw new Error(`${server.publicPackageName} tarball has unexpected mcpName or bin: ${JSON.stringify({ mcpName: manifest.mcpName, bin: manifest.bin })}`);
            }

            const protocolVersion = await verifyInitializeHandshakeAsync(tarball, server.standaloneBinName, workDirectory);
            log(`Verified ${packResult.filename}: ${server.standaloneBinName} answered initialize (protocol ${protocolVersion}).`);
        }
    } finally {
        await rm(workDirectory, { recursive: true, force: true });
    }
};

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMainModule) {
    try {
        await verifyMcpServerPackagesAsync();
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
