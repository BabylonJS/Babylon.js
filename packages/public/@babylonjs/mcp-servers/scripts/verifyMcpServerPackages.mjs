import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mcpServerCatalog } from "./mcpServerCatalog.mjs";
import { withoutPrivateKey } from "./publishMcpRegistry.mjs";
import { validateMcpRegistryMetadata } from "./validateMcpRegistryMetadata.mjs";

const ScriptDirectory = dirname(fileURLToPath(import.meta.url));
const DefaultRepositoryRoot = resolve(ScriptDirectory, "../../../../..");
const HandshakeTimeoutMs = 120_000;
const ExitTimeoutMs = 5_000;

/**
 * Resolves npm's JavaScript entry point so npm runs through Node without a shell. This keeps argument
 * boundaries intact on every platform, including Windows paths that contain spaces.
 */
export const resolveNpmCli = (env = process.env, execPath = process.execPath) => {
    const candidates = [
        env.npm_execpath,
        join(dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js"),
        join(dirname(execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
    ];
    const cli = candidates.find((candidate) => candidate && /\.c?js$/u.test(candidate) && existsSync(candidate));
    if (!cli) {
        throw new Error("Could not locate npm-cli.js; run this script through npm (for example `npm run verify:mcp-packages`).");
    }
    return cli;
};

export const runNpm = (args, cwd, npmCli = resolveNpmCli()) => {
    const result = spawnSync(process.execPath, [npmCli, ...args], {
        cwd,
        encoding: "utf8",
        env: withoutPrivateKey(process.env),
        shell: false,
        stdio: ["ignore", "pipe", "inherit"],
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`npm ${args.join(" ")} exited with status ${result.status}`);
    }
    return result.stdout;
};

const NodeShebang = /^#!\/usr\/bin\/env node\r?\n/u;

/**
 * Checks that a packed bin starts with a Node shebang. The handshake runs the entry point with Node
 * directly, so it would not notice a missing shebang, which npm needs to run the bin on Unix.
 * @param {string} entryPoint Path of the packed bin target.
 * @param {string} label Name used in error messages.
 */
export const assertNodeShebangAsync = async (entryPoint, label) => {
    const source = await readFile(entryPoint, "utf8");
    if (!NodeShebang.test(source)) {
        throw new Error(`${label} bin ${entryPoint} must start with "#!/usr/bin/env node"`);
    }
};

const extractTarball = (tarball, destination) => {
    const result = spawnSync("tar", ["-xzf", tarball, "-C", destination], { encoding: "utf8", shell: false });
    if (result.status !== 0) {
        throw new Error(`Could not extract ${tarball}: ${result.stderr}`);
    }
};

/**
 * Starts the packed server entry point directly with Node, waits for a successful MCP `initialize`
 * response, and always terminates the server and waits for it to exit, on success, failure, or timeout.
 * @param {string} entryPoint Path of the packed server script.
 * @param {string} label Name used in error messages.
 * @param {{ cwd?: string, timeoutMs?: number, args?: string[] }} [options]
 * @returns {Promise<string>} The protocol version from the `initialize` response.
 */
export const verifyInitializeHandshakeAsync = async (entryPoint, label, { cwd, timeoutMs = HandshakeTimeoutMs, args = [] } = {}) => {
    const child = spawn(process.execPath, [entryPoint, ...args], { cwd, env: withoutPrivateKey(process.env), shell: false, stdio: ["pipe", "pipe", "pipe"] });
    const exited = new Promise((resolveExit) => child.once("close", resolveExit));
    let stderr = "";
    let timeout;

    const handshake = new Promise((resolvePromise, rejectPromise) => {
        let stdout = "";
        timeout = setTimeout(() => rejectPromise(new Error(`${label} did not answer initialize within ${timeoutMs} ms. stderr: ${stderr}`)), timeoutMs);
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
            for (const line of stdout.split(/\r?\n/u)) {
                try {
                    const message = JSON.parse(line);
                    if (message.id === 1 && message.result?.protocolVersion) {
                        resolvePromise(message.result.protocolVersion);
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
        child.on("error", rejectPromise);
        child.on("exit", (code, signal) => rejectPromise(new Error(`${label} exited (code ${code}, signal ${signal}) before answering initialize. stderr: ${stderr}`)));
        child.stdin.on("error", () => {});
        child.stdin.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "babylonjs-release-check", version: "1.0.0" } } })}\n`
        );
    });

    try {
        return await handshake;
    } finally {
        clearTimeout(timeout);
        child.stdin.destroy();
        if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
        }
        await Promise.race([exited, new Promise((resolveWait) => setTimeout(resolveWait, ExitTimeoutMs).unref())]);
        child.stdout.destroy();
        child.stderr.destroy();
    }
};

/**
 * Validates the Registry manifests, then packs every standalone MCP server package and verifies the
 * tarball contents, the packed `server.json`, `mcpName`, bin, and a live MCP `initialize` handshake from
 * the packed entry point. Run before npm publication so a broken package fails the release before any
 * workspace is published. Packs with lifecycle scripts disabled, like the release, so it checks the outputs
 * already built by `build:es6` instead of letting `prepack` rebuild them.
 */
export const verifyMcpServerPackagesAsync = async ({ repositoryRoot = DefaultRepositoryRoot, servers = mcpServerCatalog, log = console.log } = {}) => {
    const validatedEntries = await validateMcpRegistryMetadata(repositoryRoot);
    const npmCli = resolveNpmCli();
    const workDirectory = await mkdtemp(join(tmpdir(), "babylonjs-mcp-packages-"));
    try {
        for (const server of servers) {
            const validated = validatedEntries.find(({ packageJson }) => packageJson.name === server.publicPackageName);
            if (!validated) {
                throw new Error(`${server.publicPackageName} was not found in the validated MCP Registry manifests`);
            }

            const stdout = runNpm(["pack", "-w", server.publicPackageName, "--ignore-scripts", "--pack-destination", workDirectory, "--json"], repositoryRoot, npmCli);
            const [packResult] = JSON.parse(stdout.slice(stdout.indexOf("[")));
            const tarball = join(workDirectory, packResult.filename);
            const extractDirectory = join(workDirectory, server.id);
            await mkdir(extractDirectory);
            extractTarball(tarball, extractDirectory);
            const packageRoot = join(extractDirectory, "package");

            for (const requiredFile of [`dist/${server.outputName}`, "package.json", "server.json", "README.md"]) {
                if (!existsSync(join(packageRoot, requiredFile))) {
                    throw new Error(`${server.publicPackageName} tarball is missing ${requiredFile}; run \`npm run build:es6\` (or the package build) first`);
                }
            }

            const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
            const expectedBin = JSON.stringify({ [server.standaloneBinName]: `dist/${server.outputName}` });
            if (manifest.mcpName !== server.registryName || JSON.stringify(manifest.bin) !== expectedBin) {
                throw new Error(`${server.publicPackageName} tarball has unexpected mcpName or bin: ${JSON.stringify({ mcpName: manifest.mcpName, bin: manifest.bin })}`);
            }

            const packedServerJson = JSON.parse(await readFile(join(packageRoot, "server.json"), "utf8"));
            if (JSON.stringify(packedServerJson) !== JSON.stringify(validated.serverJson)) {
                throw new Error(`${server.publicPackageName} tarball server.json does not match the validated manifest`);
            }

            const entryPoint = join(packageRoot, Object.values(manifest.bin)[0]);
            await assertNodeShebangAsync(entryPoint, server.standaloneBinName);
            const protocolVersion = await verifyInitializeHandshakeAsync(entryPoint, server.standaloneBinName, { cwd: extractDirectory });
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
