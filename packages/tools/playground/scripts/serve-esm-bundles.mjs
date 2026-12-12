import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const defaultRoot = resolve(repoRoot, "packages/tools/playground/.temp");
const root = resolveArgument("--root", defaultRoot);
const host = stringArgument("--host", "127.0.0.1");
const port = Number(stringArgument("--port", "1374"));
const contentTypes = new Map([
    [".js", "text/javascript; charset=utf-8"],
    [".json", "application/json; charset=utf-8"],
]);

function stringArgument(name, fallback) {
    const index = process.argv.indexOf(name);
    if (index === -1) {
        return fallback;
    }
    const value = process.argv[index + 1];
    if (!value) {
        throw new Error(`${name} requires a value.`);
    }
    return value;
}

function resolveArgument(name, fallback) {
    return resolve(process.cwd(), stringArgument(name, fallback));
}

async function loadFiles(directory) {
    const files = new Map();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name);
        if (entry.isDirectory()) {
            for (const [nestedPath, contents] of await loadFiles(path)) {
                files.set(nestedPath, contents);
            }
        } else if (entry.isFile()) {
            files.set(path, await readFile(path));
        }
    }
    return files;
}

async function loadGeneration(directory) {
    const manifestPath = resolve(directory, "manifest.json");
    let lastError;
    for (let attempt = 0; attempt < 20; attempt++) {
        try {
            const before = await readFile(manifestPath);
            const files = await loadFiles(directory);
            const after = await readFile(manifestPath);
            if (before.equals(after) && before.equals(files.get(manifestPath))) {
                return files;
            }
        } catch (error) {
            if (error?.code !== "ENOENT") {
                throw error;
            }
            lastError = error;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw lastError ?? new Error(`Unable to load one complete ESM generation from ${directory}.`);
}

const esmRoot = resolve(root, "esm");
const files = new Map([...(await loadGeneration(esmRoot))].map(([path, contents]) => [`/esm/${relative(esmRoot, path).split(sep).join("/")}`, { path, contents }]));

const server = createServer((request, response) => {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url ?? "/", `http://${request.headers.host ?? host}`).pathname);
    } catch {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Bad request");
        return;
    }
    const file = files.get(pathname);
    if (!file && pathname !== "/esm" && !pathname.startsWith("/esm/")) {
        response.writeHead(403).end("Forbidden");
        return;
    }
    if (!file) {
        response.writeHead(404, { "Access-Control-Allow-Origin": "*" }).end("Not found");
        return;
    }

    response.writeHead(200, {
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
        "Content-Length": file.contents.byteLength,
        "Content-Type": contentTypes.get(extname(file.path)) ?? "application/octet-stream",
    });
    response.end(file.contents);
});

server.listen(port, host, () => {
    console.log(`Playground ESM bundles available at http://${host}:${port}/esm/`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
}
