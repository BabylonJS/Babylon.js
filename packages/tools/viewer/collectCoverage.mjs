/* eslint-disable no-console */

// Loads the analyze bundle (see rollup.config.analyze.mjs) in Chromium with V8 code coverage enabled.
// Interact with the viewer, then press "Collect Coverage" to generate a flame chart of the
// approximate unused bytes per file. For line-level detail, use the DevTools Coverage panel.

import { chromium } from "@playwright/test";
import open from "open";
import { mkdirSync } from "fs";
import path from "path";
import { createServer } from "vite";
import { generateFlameChart } from "../../../scripts/folderSizeFlameChart.mjs";

const analyzeDirectory = path.resolve("dist/analyze");
const repoRoot = path.resolve("../../..");
const outputFile = "dist/coverage/flameChart";

/**
 * Computes the fraction of a script's source that V8 never executed.
 * @param entry A Playwright JS coverage entry (with detailed block coverage).
 * @returns The unused fraction, between 0 and 1.
 */
function getUnusedFraction(entry) {
    const executed = new Uint8Array(entry.source.length).fill(1);
    // Apply outer ranges before the ranges nested inside them so the innermost count wins.
    const ranges = entry.functions.flatMap((fn) => fn.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    for (const range of ranges) {
        executed.fill(range.count > 0 ? 1 : 0, range.startOffset, range.endOffset);
    }
    const unused = executed.reduce((count, value) => count + (value ^ 1), 0);
    return entry.source.length ? unused / entry.source.length : 0;
}

const server = await createServer({ configFile: path.resolve("vite.config.mjs") });
await server.listen();
const baseUrl = server.resolvedUrls.local[0];

const browser = await chromium.launch({ headless: false });
try {
    const page = await browser.newPage();
    let requestCollect;
    const collectRequested = new Promise((resolve, reject) => {
        requestCollect = resolve;
        page.on("close", () => reject(new Error("The page was closed before coverage was collected.")));
    });
    await page.exposeFunction("collectCoverage", () => requestCollect());
    await page.addInitScript(() => {
        addEventListener("DOMContentLoaded", () => {
            const button = document.createElement("button");
            button.textContent = "Collect Coverage";
            button.style.cssText = "position: absolute; top: 10px; left: 10px; z-index: 1";
            button.onclick = () => {
                button.disabled = true;
                window.collectCoverage();
            };
            document.body.append(button);
        });
    });

    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await page.goto(new URL("packages/tools/viewer/test/apps/web/analyze.html", baseUrl).href);
    console.log("Interact with the viewer, then press the Collect Coverage button.");
    await collectRequested;

    const unusedFractions = new Map();
    for (const entry of await page.coverage.stopJSCoverage()) {
        const filePath = path.join(repoRoot, decodeURIComponent(new URL(entry.url).pathname));
        if (filePath.startsWith(analyzeDirectory + path.sep)) {
            unusedFractions.set(filePath, getUnusedFraction(entry));
        }
    }
    console.log(`Collected coverage for ${unusedFractions.size} files.`);

    mkdirSync(path.dirname(outputFile), { recursive: true });
    // Files that were never loaded are entirely unused.
    const pattern = "**/*.js";
    await generateFlameChart(
        analyzeDirectory,
        pattern,
        outputFile,
        `Approximate unused bytes in files and folders matching glob '${pattern}' under '${analyzeDirectory}'`,
        (file, size) => Math.round(size * (unusedFractions.get(file) ?? 1))
    );
    await open(path.resolve(`${outputFile}.svg`));
} finally {
    await browser.close();
    await server.close();
}
