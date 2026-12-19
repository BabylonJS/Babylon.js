const { statSync, writeFileSync, readFileSync } = require("fs");
const https = require("https");
const path = require("path");

// Absolute per-case growth caps (in bytes) applied in addition to the
// percentage thresholds. Some cases must stay minimal regardless of their
// percentage headroom, so any single PR that grows them past the cap fails
// the build. The thin engine is the strictest: it may not grow by more than
// 2 KB in a single PR.
// The percentage thresholds compare against the last release (production CDN),
// but the caps compare against the latest master build. Otherwise all growth
// merged since the last release counts against every PR.
const absoluteGrowthCaps = {
    thinEngineOnly: 4000,
};

const releaseBaselineUrl = "https://cdn.babylonjs.com/fileSizes.json";
const defaultSnapshotBaseUrl = "https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net";
const requestTimeoutMs = 30000;

function getMasterBaselineUrl(env) {
    // An undefined pipeline variable is passed through as the literal "$(SNAPSHOT_CDN_URL)" macro.
    const configuredBaseUrl = env.SNAPSHOT_CDN_URL;
    const baseUrl = configuredBaseUrl && configuredBaseUrl.startsWith("https://") ? configuredBaseUrl.replace(/\/+$/, "") : defaultSnapshotBaseUrl;
    return `${baseUrl}/refs/heads/master/fileSizes.json`;
}

// The caps limit the growth of a single PR, so only PR builds (and local runs) enforce them.
// A batched master build can combine several PRs that each passed, and failing it would skip
// the upload of the master file sizes that PRs compare against. Release builds include every
// change since the previous release.
function shouldEnforceGrowthCaps(env) {
    return env.BUILD_REASON === undefined || env.BUILD_REASON === "PullRequest";
}

function fetchJson(url, timeoutMs = requestTimeoutMs) {
    return new Promise((resolve, reject) => {
        const request = https.get(url, (res) => {
            res.on("error", reject);
            if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`GET ${url} returned ${res.statusCode}`));
                return;
            }
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
                data += chunk;
            });
            res.on("end", () => {
                try {
                    resolve({ data: JSON.parse(data), lastModified: res.headers["last-modified"] });
                } catch (e) {
                    reject(new Error(`Invalid JSON from ${url}: ${e.message}`));
                }
            });
        });
        request.on("error", reject);
        // Fires on socket inactivity, both before and after the response headers arrive.
        request.setTimeout(timeoutMs, () => {
            const error = new Error(`GET ${url} timed out after ${timeoutMs} ms`);
            reject(error);
            request.destroy(error);
        });
    });
}

// Two formats exist. The legacy one has a single file per case, keyed by "<case>.js".
// The current one is keyed by the case name, with a main and an async entry.
function getBaselineSizes(fileSizes, filename) {
    if (filename.endsWith(".js")) {
        return { main: fileSizes[filename], async: -1 };
    }
    return { main: fileSizes[filename].main, async: fileSizes[filename].async };
}

// Returns the main bundle size of a case, or undefined if the report has no valid size for it.
function readMainSize(fileSizes, caseName) {
    const entry = fileSizes?.[caseName] ?? fileSizes?.[`${caseName}.js`];
    const main = typeof entry === "number" ? entry : entry?.main;
    return Number.isInteger(main) && main > 0 ? main : undefined;
}

function checkGrowthCaps(sizes, releaseFileSizes, masterFileSizes, log) {
    let passed = true;
    for (const caseName in absoluteGrowthCaps) {
        const absoluteCap = absoluteGrowthCaps[caseName];
        const currentMainSize = sizes[caseName]?.main;
        if (currentMainSize === undefined) {
            log(`##[warn] Case ${caseName} not found in the new file sizes; its growth cap was not checked`);
            continue;
        }
        let baselineName = "master";
        let baselineSize = masterFileSizes ? readMainSize(masterFileSizes, caseName) : undefined;
        if (baselineSize === undefined) {
            if (masterFileSizes) {
                log(`##[warn] The master file sizes have no valid size for ${caseName}; its growth cap uses the release file sizes`);
            }
            baselineName = "release";
            baselineSize = readMainSize(releaseFileSizes, caseName);
        }
        if (baselineSize === undefined) {
            log(`##[warn] No valid baseline size for ${caseName}; its growth cap was not checked`);
            continue;
        }
        const growth = currentMainSize - baselineSize;
        if (growth > absoluteCap) {
            log(
                `##[error] File size for ${caseName} has increased from ${baselineSize} (${baselineName}) to ${currentMainSize} - grew ${growth} bytes, more than the ${absoluteCap} byte cap for this case`
            );
            passed = false;
        } else {
            log(`##[info] File size for ${caseName} changed by ${growth} bytes compared to ${baselineName} (cap: ${absoluteCap} bytes)`);
        }
    }
    return passed;
}

function checkReleaseThresholds(sizes, fileSizes, env, log) {
    const errorThreshold = Number.parseFloat(env.errorThreshold || "1.1");
    const warningThreshold = Number.parseFloat(env.warningThreshold || "1.05");
    let passed = true;
    for (const filename in fileSizes) {
        const caseName = filename.replace(".js", "");
        if (!sizes[caseName]) {
            log(`##[warn] Case ${caseName} not found in the new file sizes`);
            continue;
        }
        const currentMainSize = sizes[caseName].main;
        const currentAsyncSize = sizes[caseName].async;
        const { main: loadedMainSize, async: loadedAsyncSize } = getBaselineSizes(fileSizes, filename);
        if (loadedMainSize < currentMainSize) {
            if (currentMainSize > loadedMainSize * errorThreshold) {
                log(`##[error] File size for ${filename} has increased from ${loadedMainSize} to ${currentMainSize} - more than ${Math.floor((errorThreshold - 1) * 100)}%`);
                passed = false;
            } else if (currentMainSize > loadedMainSize * warningThreshold) {
                log(`##[warn] File size for ${filename} has increased from ${loadedMainSize} to ${currentMainSize} - more than ${Math.floor((warningThreshold - 1) * 100)}%`);
            } else {
                log(`##[info] File size for ${filename} has increased from ${loadedMainSize} to ${currentMainSize}`);
            }
        } else {
            log(`##[info] File size for ${filename} has decreased from ${loadedMainSize} to ${currentMainSize}`);
        }
        // just warn about async for now
        if (loadedAsyncSize && currentAsyncSize && loadedAsyncSize !== -1 && loadedAsyncSize < currentAsyncSize) {
            log(`##[warn] File size for ${filename} async has increased from ${loadedAsyncSize} to ${currentAsyncSize}`);
        }
    }
    return passed;
}

async function compareFileSizesAsync(sizes, env = process.env, log = console.log, timeoutMs = requestTimeoutMs) {
    const enforceGrowthCaps = shouldEnforceGrowthCaps(env);
    const masterBaselineUrl = getMasterBaselineUrl(env);
    const [releaseResult, masterResult] = await Promise.allSettled([
        fetchJson(releaseBaselineUrl, timeoutMs),
        enforceGrowthCaps ? fetchJson(masterBaselineUrl, timeoutMs) : Promise.resolve(null),
    ]);
    if (releaseResult.status === "rejected") {
        throw releaseResult.reason;
    }
    const releaseFileSizes = releaseResult.value.data;

    let capsPassed = true;
    if (enforceGrowthCaps) {
        let masterFileSizes = null;
        if (masterResult.status === "fulfilled") {
            masterFileSizes = masterResult.value.data;
            log(`##[info] Growth caps compare against ${masterBaselineUrl} (last modified: ${masterResult.value.lastModified ?? "unknown"})`);
        } else {
            log(`##[warn] Could not load the master file sizes (${masterResult.reason.message}); growth caps use the release file sizes`);
        }
        capsPassed = checkGrowthCaps(sizes, releaseFileSizes, masterFileSizes, log);
    } else {
        log(`##[info] Growth caps are only enforced on pull request builds (build reason: ${env.BUILD_REASON})`);
    }
    const thresholdsPassed = checkReleaseThresholds(sizes, releaseFileSizes, env, log);
    return capsPassed && thresholdsPassed;
}

function collectFileSizes() {
    const glob = require("glob");
    const sizes = {};
    glob.globSync("./dist/*").forEach((file) => {
        // ignore files, only operate on directories
        if (statSync(file).isFile()) {
            return;
        }
        // each directory is a case. each case has a file called "main.js" and "async.js".
        // We want to write down the size of these files in a map with the directory name as a key
        // if the files don't exist, skip the case
        let mainSize = -1;
        let asyncSize = -1;

        try {
            mainSize = statSync(path.join(file, "main.js")).size;
        } catch {
            console.log(`##[error] main.js not found in ${file}`);
            process.exit(1);
        }
        try {
            asyncSize = statSync(path.join(file, "async.js")).size;
        } catch {
            console.log(`##[warn] async.js not found in ${file}`);
        }
        sizes[path.basename(file)] = {
            main: mainSize,
            async: asyncSize,
        };
    });
    return sizes;
}

if (require.main === module) {
    // allow overriding the error and warning thresholds using flags.json
    // errorThreshold: 1.1
    // warningThreshold: 1.05
    const flags = JSON.parse(readFileSync("../../../.build/flags.json", "utf8"));
    for (const key in flags) {
        process.env[key] = flags[key];
    }

    const sizes = collectFileSizes();
    writeFileSync("./dist/fileSizes.json", JSON.stringify(sizes, null, 2));

    compareFileSizesAsync(sizes).then(
        (passed) => {
            if (!passed) {
                process.exit(1);
            }
        },
        (e) => {
            console.log(`##[error] ${e.message}`);
            process.exit(1);
        }
    );
}

module.exports = { absoluteGrowthCaps, compareFileSizesAsync, fetchJson, getMasterBaselineUrl };
