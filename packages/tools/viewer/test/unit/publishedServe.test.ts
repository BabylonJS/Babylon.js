import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const serverScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../public/@babylonjs/viewer/serve.mjs");

describe("viewer local static server (serve.mjs)", () => {
    let dir: string;
    let server: ChildProcess;
    let baseUrl: string;
    let hasSymlink = false;

    beforeAll(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "viewer-serve-"));
        fs.writeFileSync(path.join(dir, "model.glb"), "0123456789");
        fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify({ value: "x".repeat(200) }));
        fs.writeFileSync(path.join(dir, "blob.bin"), "glb-bytes");
        try {
            fs.symlinkSync(path.join(dir, "blob.bin"), path.join(dir, "linked.glb"));
            hasSymlink = true;
        } catch {
            // Creating symlinks can require extra privileges (e.g. on Windows).
        }

        server = spawn(process.execPath, [serverScript], { cwd: dir, env: { ...process.env, HOST: "127.0.0.1", PORT: "0" } });
        baseUrl = await new Promise<string>((resolve, reject) => {
            server.stdout!.on("data", (chunk: Buffer) => {
                const match = /http:\/\/[^\s]+/.exec(chunk.toString());
                if (match) {
                    resolve(match[0]);
                }
            });
            server.on("exit", (code) => reject(new Error(`serve.mjs exited with code ${code}`)));
        });
    });

    afterAll(async () => {
        // Wait for the server to exit: Windows cannot delete a directory that is a running process's working directory.
        if (server && server.exitCode === null && server.signalCode === null) {
            const exited = new Promise((resolve) => server.once("exit", resolve));
            server.kill();
            await exited;
        }
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });

    it("serves single byte ranges for GET", async () => {
        const response = await fetch(`${baseUrl}/model.glb`, { headers: { Range: "bytes=2-4" } });
        expect(response.status).toBe(206);
        expect(response.headers.get("content-range")).toBe("bytes 2-4/10");
        expect(await response.text()).toBe("234");

        const unsatisfiable = await fetch(`${baseUrl}/model.glb`, { headers: { Range: "bytes=20-30" } });
        expect(unsatisfiable.status).toBe(416);
        expect(unsatisfiable.headers.get("content-range")).toBe("bytes */10");
    });

    it("ignores Range on HEAD and when If-Range is present", async () => {
        const head = await fetch(`${baseUrl}/model.glb`, { method: "HEAD", headers: { Range: "bytes=2-4" } });
        expect(head.status).toBe(200);
        expect(head.headers.get("content-length")).toBe("10");

        const conditional = await fetch(`${baseUrl}/model.glb`, { headers: { Range: "bytes=2-4", "If-Range": '"some-etag"' } });
        expect(conditional.status).toBe(200);
        expect(await conditional.text()).toBe("0123456789");
    });

    it("negotiates the content encoding with quality values", async () => {
        const encodingFor = async (acceptEncoding: string) =>
            (await fetch(`${baseUrl}/data.json`, { headers: { "Accept-Encoding": acceptEncoding } })).headers.get("content-encoding");
        expect(await encodingFor("br, gzip")).toBe("br");
        expect(await encodingFor("br;q=0, gzip")).toBe("gzip");
        expect(await encodingFor("gzip;q=0.5, br;q=0.4")).toBe("gzip");
        expect(await encodingFor("identity;q=1, *;q=0.5")).toBeNull();
        expect(await encodingFor("*;q=0")).toBeNull();
        // An explicit rejection overrides the wildcard, even with whitespace before ";".
        expect(await encodingFor("br ;q=0, gzip;q=0.5, *;q=1")).toBe("gzip");

        const response = await fetch(`${baseUrl}/data.json`, { headers: { "Accept-Encoding": "identity" } });
        expect(response.headers.get("vary")).toBe("Accept-Encoding");
    });

    it("derives the media type from the requested name for linked files", async ({ skip }) => {
        if (!hasSymlink) {
            skip();
        }
        const response = await fetch(`${baseUrl}/linked.glb`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("model/gltf-binary");
        expect(await response.text()).toBe("glb-bytes");
    });

    it("returns 404 for missing files and malformed URLs", async () => {
        expect((await fetch(`${baseUrl}/%E0%A4%A`)).status).toBe(404);
        expect((await fetch(`${baseUrl}/missing.glb`)).status).toBe(404);
    });
});
