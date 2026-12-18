/* eslint-disable no-console */

/**
 * Resizes a PNG image to a 32x32 avatar and prints its base64 encoding to stdout.
 *
 * Usage: node scripts/makeAvatar.mjs <source> [zoom]
 *
 * The source can be:
 *   - A local file path
 *   - An HTTP/HTTPS URL pointing to a raw image
 *   - A Babylon.js forum username (e.g. "RaananW") — the avatar is fetched from the forum
 *
 * The optional zoom argument (0–1) crops to a centered portion of the source
 * before resizing. For example, 0.75 keeps the inner 75% of the image.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { get as httpsGet } from "node:https";
import { get as httpGet } from "node:http";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const inputPath = process.argv[2];
if (!inputPath) {
    console.error("Usage: node scripts/makeAvatar.mjs <file-path | url | forum-username> [zoom]");
    process.exit(1);
}

const zoom = process.argv[3] ? parseFloat(process.argv[3]) : undefined;
if (zoom !== undefined && (isNaN(zoom) || zoom <= 0 || zoom > 1)) {
    console.error("Zoom must be a number between 0 (exclusive) and 1 (inclusive).");
    process.exit(1);
}

function fetchUrl(url, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        const getter = url.startsWith("https") ? httpsGet : httpGet;
        getter(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                if (maxRedirects <= 0) {
                    reject(new Error("Too many redirects"));
                    return;
                }
                const redirectUrl = new URL(res.headers.location, url).href;
                resolve(fetchUrl(redirectUrl, maxRedirects - 1));
                return;
            }
            if (res.statusCode !== 200) {
                reject(new Error(`HTTP ${res.statusCode} for ${url}`));
                return;
            }
            const chunks = [];
            res.on("data", (chunk) => chunks.push(chunk));
            res.on("end", () => resolve(Buffer.concat(chunks)));
            res.on("error", reject);
        }).on("error", reject);
    });
}

async function fetchForumAvatarUrl(username, size = 96) {
    const userJson = JSON.parse((await fetchUrl(`https://forum.babylonjs.com/u/${username}.json`)).toString("utf-8"));
    const avatarTemplate = userJson.user?.avatar_template;
    if (!avatarTemplate) {
        throw new Error(`No avatar found for forum user "${username}"`);
    }
    const relativePath = avatarTemplate.replace("{size}", String(size));
    return `https://forum.babylonjs.com${relativePath}`;
}

const isUrl = /^https?:\/\//i.test(inputPath);
const isFilePath = !isUrl && (inputPath.includes("/") || inputPath.includes("\\") || existsSync(resolve(inputPath)));

let inputBuffer;
if (isUrl) {
    inputBuffer = await fetchUrl(inputPath);
} else if (isFilePath) {
    inputBuffer = await readFile(resolve(inputPath));
} else {
    // Treat as a Babylon.js forum username
    const avatarUrl = await fetchForumAvatarUrl(inputPath);
    inputBuffer = await fetchUrl(avatarUrl);
}

// Decode, crop and resize with the browser's image pipeline (supports PNG, JPEG, WebP, ...).
const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    const base64 = await page.evaluate(
        async ({ data, zoom }) => {
            const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
            let [sx, sy, sw, sh] = [0, 0, bitmap.width, bitmap.height];
            if (zoom !== null && zoom < 1) {
                // Keep at least one source pixel so a small zoom cannot produce an empty crop.
                sw = Math.max(1, Math.round(bitmap.width * zoom));
                sh = Math.max(1, Math.round(bitmap.height * zoom));
                sx = Math.round((bitmap.width - sw) / 2);
                sy = Math.round((bitmap.height - sh) / 2);
            }
            // Fit ("contain") into a transparent 32x32 canvas.
            const scale = Math.min(32 / sw, 32 / sh);
            const [dw, dh] = [Math.max(1, Math.round(sw * scale)), Math.max(1, Math.round(sh * scale))];
            const canvas = new OffscreenCanvas(32, 32);
            const context = canvas.getContext("2d");
            context.imageSmoothingQuality = "high";
            context.drawImage(bitmap, sx, sy, sw, sh, Math.floor((32 - dw) / 2), Math.floor((32 - dh) / 2), dw, dh);
            const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
            return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
        },
        { data: inputBuffer.toString("base64"), zoom: zoom ?? null }
    );
    console.log(base64);
} finally {
    await browser.close();
}
