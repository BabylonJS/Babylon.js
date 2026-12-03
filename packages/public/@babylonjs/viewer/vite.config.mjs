"use strict";

/* eslint-disable no-console */

import { defineConfig, loadEnv } from "vite";
import { styleText } from "util";

export default defineConfig(({ mode }) => {
    const env = loadEnv(mode, process.cwd());

    const port = env.VIEWER_PORT ?? 1343;
    console.log(`${styleText("bold", `Web Test App`)}: ${styleText("cyan", `http://localhost:${port}/test/apps/web/index.html`)}`);

    return {
        root: ".",
        server: {
            port,
        },
    };
});
