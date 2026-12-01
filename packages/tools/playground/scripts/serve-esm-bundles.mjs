import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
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

const server = createServer(async (request, response) => {
    let pathname;
    try {
        pathname = decodeURIComponent(new URL(request.url ?? "/", `http://${request.headers.host ?? host}`).pathname);
    } catch {
        response.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Bad request");
        return;
    }
    const requestedPath = resolve(root, `.${pathname}`);
    if (requestedPath !== root && !requestedPath.startsWith(`${root}${sep}`)) {
        response.writeHead(403).end("Forbidden");
        return;
    }

    const fileStats = await stat(requestedPath).catch(() => undefined);
    if (!fileStats?.isFile()) {
        response.writeHead(404, { "Access-Control-Allow-Origin": "*" }).end("Not found");
        return;
    }

    const stream = createReadStream(requestedPath);
    stream.once("error", () => {
        if (!response.headersSent) {
            response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" }).end("Unable to read file");
        } else {
            response.destroy();
        }
    });
    stream.once("open", () => {
        response.writeHead(200, {
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
            "Content-Length": fileStats.size,
            "Content-Type": contentTypes.get(extname(requestedPath)) ?? "application/octet-stream",
        });
        stream.pipe(response);
    });
});

server.listen(port, host, () => {
    console.log(`Playground ESM bundles available at http://${host}:${port}/esm/`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => server.close(() => process.exit(0)));
}
