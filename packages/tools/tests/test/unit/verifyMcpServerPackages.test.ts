import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { assertNodeShebangAsync, resolveNpmCli, runNpm, verifyInitializeHandshakeAsync } from "../../../../public/@babylonjs/mcp-servers/scripts/verifyMcpServerPackages.mjs";

const temporaryDirectories: string[] = [];
const createTemporaryDirectory = (name = "babylonjs mcp verify ") => {
    const directory = realpathSync.native(mkdtempSync(join(tmpdir(), name)));
    temporaryDirectories.push(directory);
    return directory;
};

const isRunning = (pid: number) => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

// Writes a fake server that records its pid and keeps running until it is killed.
const writeServer = (directory: string, answersInitialize: boolean) => {
    const pidFile = join(directory, "pid");
    const entryPoint = join(directory, "server.mjs");
    const answer = answersInitialize
        ? `process.stdin.on("data", () => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } }) + "\\n"));`
        : "";
    writeFileSync(
        entryPoint,
        `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n${answer}\nsetInterval(() => {}, 1000);\n`
    );
    return { entryPoint, readPid: () => Number(readFileSync(pidFile, "utf8")) };
};

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("MCP package verification", () => {
    it("stops the server after a successful initialize handshake", async () => {
        const directory = createTemporaryDirectory();
        const { entryPoint, readPid } = writeServer(directory, true);

        await expect(verifyInitializeHandshakeAsync(entryPoint, "fake-server", { cwd: directory })).resolves.toBe("2025-06-18");
        expect(isRunning(readPid())).toBe(false);
    });

    it("stops a hung server when the handshake times out", async () => {
        const directory = createTemporaryDirectory();
        const { entryPoint, readPid } = writeServer(directory, false);

        await expect(verifyInitializeHandshakeAsync(entryPoint, "hung-server", { cwd: directory, timeoutMs: 1000 })).rejects.toThrow("did not answer initialize within 1000 ms");
        expect(isRunning(readPid())).toBe(false);
    });

    it("accepts a packed bin with a Node shebang and rejects one without it", async () => {
        const directory = createTemporaryDirectory();
        const withShebang = join(directory, "with-shebang.js");
        const withoutShebang = join(directory, "without-shebang.js");
        writeFileSync(withShebang, "#!/usr/bin/env node\nconsole.log(1);\n");
        writeFileSync(withoutShebang, "console.log(1);\n");

        await expect(assertNodeShebangAsync(withShebang, "good-bin")).resolves.toBeUndefined();
        await expect(assertNodeShebangAsync(withoutShebang, "bad-bin")).rejects.toThrow("bad-bin bin");
    });

    it("runs npm without a shell so paths with spaces stay one argument", () => {
        const directory = createTemporaryDirectory();
        const prefix = join(directory, "prefix with spaces");
        mkdirSync(prefix);

        expect(resolveNpmCli()).toMatch(/\.c?js$/u);
        expect(runNpm(["prefix", "--prefix", prefix], directory).trim()).toBe(prefix);
    });
});
