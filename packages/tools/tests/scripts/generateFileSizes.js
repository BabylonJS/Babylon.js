const { statSync, writeFileSync, readFileSync } = require("fs");
const glob = require("glob");
const path = require("path");

// allow overriding the error and warning thresholds using flags.json
// errorThreshold: 1.1
// warningThreshold: 1.05
const flags = JSON.parse(readFileSync("../../../.build/flags.json", "utf8"));
for (const key in flags) {
    process.env[key] = flags[key];
}

// Absolute per-case growth caps (in bytes) applied in addition to the
// percentage thresholds above. Some cases must stay minimal regardless of
// their percentage headroom, so any single PR that grows them past the cap
// fails the build. The thin engine is the strictest: it may not grow by more
// than 2 KB in a single PR.
// The percentage thresholds compare against the last release (production CDN),
// but the caps compare against the latest master build. Otherwise all growth
// merged since the last release counts against every PR.
const absoluteGrowthCaps = {
    thinEngineOnly: 2000,
};

const releaseBaselineUrl = "https://cdn.babylonjs.com/fileSizes.json";
const masterBaselineUrl = "https://snapshots-cvgtc2eugrd3cgfd.z01.azurefd.net/refs/heads/master/fileSizes.json";
// Master runs (BuildName is the Azure Pipelines snapshot path) skip the caps. A batched master
// run can combine several PRs that each passed, and failing it would skip the upload of the
// master file sizes, leaving a stale cap baseline for every later PR.
const isMasterBuild = process.env.BUILDNAME === "refs/heads/master";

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
    } catch (e) {
        console.log(`##[error] main.js not found in ${file}`);
        process.exit(1);
    }
    try {
        asyncSize = statSync(path.join(file, "async.js")).size;
    } catch (e) {
        console.log(`##[warn] async.js not found in ${file}`);
    }
    sizes[path.basename(file)] = {
        main: mainSize,
        async: asyncSize,
    };
});

writeFileSync("./dist/fileSizes.json", JSON.stringify(sizes, null, 2));

const https = require("https");

function fetchJson(url) {
    return new Promise((resolve, reject) => {
        https
            .get(url, (res) => {
                res.on("error", reject);
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error(`GET ${url} returned ${res.statusCode}`));
                    return;
                }
                let data = "";
                res.on("data", (chunk) => {
                    data += chunk;
                });
                res.on("end", () => {
                    try {
                        resolve(JSON.parse(data));
                    } catch (e) {
                        reject(new Error(`Invalid JSON from ${url}: ${e.message}`));
                    }
                });
            })
            .on("error", reject);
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

async function compareFileSizesAsync() {
    const [releaseResult, masterResult] = await Promise.allSettled([fetchJson(releaseBaselineUrl), fetchJson(masterBaselineUrl)]);
    if (releaseResult.status === "rejected") {
        throw releaseResult.reason;
    }
    const fileSizes = releaseResult.value;
    let masterFileSizes = null;
    if (masterResult.status === "fulfilled") {
        masterFileSizes = masterResult.value;
    } else {
        console.log(`##[warn] Could not load the master file sizes (${masterResult.reason.message}); growth caps use the release file sizes`);
    }

    let error = false;
    for (const filename in fileSizes) {
        const caseName = filename.replace(".js", "");
        if (!sizes[caseName]) {
            console.log(`##[warn] Case ${caseName} not found in the new file sizes`);
            continue;
        }
        const currentMainSize = sizes[caseName].main;
        const currentAsyncSize = sizes[caseName].async;
        const { main: loadedMainSize, async: loadedAsyncSize } = getBaselineSizes(fileSizes, filename);

        const absoluteCap = absoluteGrowthCaps[caseName];
        if (absoluteCap !== undefined && !isMasterBuild) {
            const capBaselineSize = masterFileSizes?.[caseName] ? masterFileSizes[caseName].main : loadedMainSize;
            const capBaselineName = masterFileSizes?.[caseName] ? "master" : "release";
            const growth = currentMainSize - capBaselineSize;
            if (growth > absoluteCap) {
                // This case has a hard per-PR byte budget that is stricter than the percentage thresholds.
                console.log(
                    `##[error] File size for ${filename} has increased from ${capBaselineSize} (${capBaselineName}) to ${currentMainSize} - grew ${growth} bytes, more than the ${absoluteCap} byte cap for this case`
                );
                error = true;
            } else {
                console.log(`##[info] File size for ${filename} changed by ${growth} bytes compared to ${capBaselineName} (cap: ${absoluteCap} bytes)`);
            }
        }

        if (loadedMainSize < currentMainSize) {
            const errorThreshold = Number.parseFloat(process.env.errorThreshold || "1.1");
            const warningThreshold = Number.parseFloat(process.env.warningThreshold || "1.05");
            if (currentMainSize > loadedMainSize * errorThreshold) {
                console.log(
                    `##[error] File size for ${filename} has increased from ${loadedMainSize} to ${currentMainSize} - more than ${Math.floor((errorThreshold - 1) * 100)}%`
                );
                error = true;
            } else if (currentMainSize > loadedMainSize * warningThreshold) {
                console.log(
                    `##[warn] File size for ${filename} has increased from ${loadedMainSize} to ${currentMainSize} - more than ${Math.floor((warningThreshold - 1) * 100)}%`
                );
            } else {
                console.log(`##[info] File size for ${filename} has increased from ${loadedMainSize} to ${currentMainSize}`);
            }
        } else {
            console.log(`##[info] File size for ${filename} has decreased from ${loadedMainSize} to ${currentMainSize}`);
        }
        // just warn about async for now
        if (loadedAsyncSize && currentAsyncSize && loadedAsyncSize !== -1 && loadedAsyncSize < currentAsyncSize) {
            console.log(`##[warn] File size for ${filename} async has increased from ${loadedAsyncSize} to ${currentAsyncSize}`);
        }
    }
    return !error;
}

compareFileSizesAsync().then(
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
