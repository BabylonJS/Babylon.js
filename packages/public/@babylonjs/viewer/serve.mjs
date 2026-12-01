// Minimal local-testing static server for this folder (the published package layout). It listens on
// loopback only. Compressible responses are encoded on the fly according to the request's
// Accept-Encoding (Brotli or gzip); pass `--brotli-max` to use Brotli quality 11, which more closely
// matches the size of pre-compressed CDN .br assets. Single byte-range requests are supported (served
// uncompressed) so loaders that use range requests (e.g. glTF `useRangeRequests`) work.
//
// Usage: npm run start:prod         (serves this folder on port 1343)
//        npm run start:prod:brotli  (same, with max-quality Brotli)

import { createReadStream, realpathSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";
import { pipeline } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";

const root = realpathSync(".");
const host = process.env.HOST || "127.0.0.1";
const port = process.env.PORT ? Number(process.env.PORT) : 1343;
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

/**
 * Resolves a request URL to a file inside the served root, following symlinks so that a link cannot
 * expose files outside it.
 * @param {string} url The request URL.
 * @returns {{ path: string, name: string, size: number } | undefined} The canonical file path, the requested (logical) file
 *   name used for the media type, and the size; or undefined when it is missing or outside the root.
 */
function resolveFile(url) {
    try {
        const pathname = decodeURIComponent(new URL(url, "http://localhost").pathname);
        let name = join(root, pathname);
        let file = realpathSync(name);
        if (statSync(file).isDirectory()) {
            name = join(name, "index.html");
            file = realpathSync(join(file, "index.html"));
        }
        if (file !== root && !file.startsWith(root + sep)) {
            return undefined;
        }
        const stats = statSync(file);
        return stats.isFile() ? { path: file, name, size: stats.size } : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Picks the response encoding from an Accept-Encoding header, honoring quality values
 * (RFC 9110 §12.5.3). The highest-weighted acceptable compression is used, preferring Brotli on ties, unless an
 * explicitly listed `identity` coding has a higher weight.
 * @param {string} header The Accept-Encoding header value.
 * @returns {"br" | "gzip" | undefined} The encoding, or undefined for identity.
 */
function negotiateEncoding(header) {
    const qualities = new Map();
    for (const part of header.split(",")) {
        const [rawName, ...parameters] = part.toLowerCase().split(";");
        // Optional whitespace is allowed around the coding and before ";" (e.g. "br ;q=0").
        const name = rawName.trim();
        if (!name) {
            continue;
        }
        const q = parameters.map((p) => p.trim()).find((p) => p.startsWith("q="));
        const quality = q ? Number(q.slice(2)) : 1;
        qualities.set(name, Number.isNaN(quality) ? 0 : quality);
    }
    const qualityOf = (encoding) => qualities.get(encoding) ?? qualities.get("*") ?? 0;
    const best = ["br", "gzip"].filter((encoding) => qualityOf(encoding) > 0).sort((a, b) => qualityOf(b) - qualityOf(a))[0];
    return best && !(qualities.has("identity") && qualities.get("identity") > qualityOf(best)) ? best : undefined;
}

/**
 * Parses a single `bytes=` range (RFC 9110 §14.1.2). Multiple ranges are not supported.
 * @param {string} header The Range header value.
 * @param {number} size The file size.
 * @returns {{ start: number, end: number } | null | undefined} The inclusive range, null when unsatisfiable, or undefined to ignore the header.
 */
function parseRange(header, size) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match || (!match[1] && !match[2])) {
        return undefined;
    }
    let start;
    let end;
    if (!match[1]) {
        start = Math.max(size - Number(match[2]), 0);
        end = size - 1;
    } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }
    return start <= end && start < size ? { start, end } : null;
}

const server = createServer((request, response) => {
    const file = resolveFile(request.url ?? "/");
    if (!file) {
        response.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
        return;
    }

    const contentType = contentTypes[extname(file.name).toLowerCase()] ?? "application/octet-stream";
    const isCompressible = compressible.test(contentType);
    const headers = { "Content-Type": contentType, "Cache-Control": "no-cache", "Accept-Ranges": "bytes", ...(isCompressible ? { Vary: "Accept-Encoding" } : {}) };

    // Range applies only to GET. This server emits no validators, so a conditional If-Range request gets the full file.
    const range = request.method === "GET" && request.headers.range && !request.headers["if-range"] ? parseRange(request.headers.range, file.size) : undefined;
    if (range === null) {
        response.writeHead(416, { ...headers, "Content-Range": `bytes */${file.size}` }).end();
        return;
    }

    let status = 200;
    let source;
    let encoder;
    if (range) {
        status = 206;
        headers["Content-Range"] = `bytes ${range.start}-${range.end}/${file.size}`;
        headers["Content-Length"] = range.end - range.start + 1;
        source = () => createReadStream(file.path, range);
    } else {
        source = () => createReadStream(file.path);
        const encoding = isCompressible ? negotiateEncoding(request.headers["accept-encoding"] ?? "") : undefined;
        if (encoding === "br") {
            encoder = createBrotliCompress({ params: { [constants.BROTLI_PARAM_QUALITY]: brotliQuality } });
        } else if (encoding === "gzip") {
            encoder = createGzip();
        }
        if (encoding) {
            headers["Content-Encoding"] = encoding;
        } else {
            headers["Content-Length"] = file.size;
        }
    }

    response.writeHead(status, headers);
    if (request.method === "HEAD") {
        response.end();
        return;
    }
    pipeline([source(), ...(encoder ? [encoder] : []), response], () => {});
});

server.listen(port, host, () => {
    const urlHost = host.includes(":") ? `[${host}]` : host;
    console.log(`Serving "${root}" at http://${urlHost}:${server.address().port} (Brotli quality ${brotliQuality})`);
});
