// Minimal local-testing static server for this folder (the published package layout).
// Responses are compressed on the fly (Brotli preferred, then gzip). Pass `--brotli-max` to use
// Brotli quality 11, which more closely matches the size of pre-compressed CDN .br assets.
//
// Usage: npm run start:prod         (serves this folder on port 1343)
//        npm run start:prod:brotli  (same, with max-quality Brotli)

import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";

const root = resolve(".");
const port = Number(process.env.PORT) || 1343;
const brotliQuality = process.argv.includes("--brotli-max") ? constants.BROTLI_MAX_QUALITY : 4;

const contentTypes = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".gltf": "model/gltf+json",
    ".glb": "model/gltf-binary",
    ".wasm": "application/wasm",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ktx2": "image/ktx2",
    ".hdr": "application/octet-stream",
    ".env": "application/octet-stream",
};
const compressible = /^(text\/|application\/(json|wasm)|image\/svg|model\/gltf\+json)/;

function resolveFile(url) {
    try {
        const pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
        let file = normalize(join(root, pathname));
        if (file !== root && !file.startsWith(root + sep)) {
            return undefined;
        }
        if (statSync(file).isDirectory()) {
            file = join(file, "index.html");
        }
        return statSync(file).isFile() ? file : undefined;
    } catch {
        return undefined;
    }
}

const server = createServer((request, response) => {
    const file = resolveFile(request.url ?? "/");
    if (!file) {
        response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
    }

    const contentType = contentTypes[extname(file).toLowerCase()] ?? "application/octet-stream";
    const accepted = request.headers["accept-encoding"] ?? "";
    let encoder;
    let encoding;
    if (compressible.test(contentType)) {
        if (/\bbr\b/.test(accepted)) {
            encoding = "br";
            encoder = createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: brotliQuality } });
        } else if (/\bgzip\b/.test(accepted)) {
            encoding = "gzip";
            encoder = createGzip();
        }
    }

    response.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-cache", ...(encoding ? { "Content-Encoding": encoding, Vary: "Accept-Encoding" } : {}) });
    if (request.method === "HEAD") {
        response.end();
        return;
    }
    const streams = [createReadStream(file), ...(encoder ? [encoder] : []), response];
    pipeline(streams, () => {});
});

server.listen(port, () => {
    console.log(`Serving "${root}" at http://localhost:${port} (Brotli quality ${brotliQuality})`);
});
