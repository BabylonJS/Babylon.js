import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { rollup } from "rollup";
// @ts-ignore -- untyped JS helper
import { stylesPlugin } from "../../../rollupStyles.mjs";

describe("Rollup styles plugin", () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "rollup-styles-"));
        fs.writeFileSync(path.join(dir, "colors.scss"), "$accent: #ff0000;\n");
        fs.writeFileSync(path.join(dir, "fonts.scss"), ".fontRegular { font-size: 14px; }\n");
        fs.writeFileSync(
            path.join(dir, "button.module.scss"),
            '@use "colors.scss" as *;\n.button { composes: fontRegular from "fonts.scss"; color: $accent; }\n.wide { composes: button; width: 100px; }\n'
        );
        fs.writeFileSync(path.join(dir, "global.scss"), "body { margin: 0; }\n");
        fs.writeFileSync(path.join(dir, "entry.js"), 'import styles from "./button.module.scss";\nimport "./global.scss";\nexport { styles };\n');
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    async function bundleAsync(minify: boolean) {
        const bundle = await rollup({ input: path.join(dir, "entry.js"), plugins: [stylesPlugin({ minify })] });
        const { output } = await bundle.generate({ format: "iife", name: "Bundle" });
        const injected: string[] = [];
        const document = { head: { appendChild: (style: { textContent: string }) => injected.push(style.textContent) }, createElement: () => ({ textContent: "" }) };
        const exports = new Function("document", `${output[0].code}\nreturn Bundle;`)(document);
        return { styles: exports.styles as Record<string, string>, sheets: injected, css: injected.join("\n") };
    }

    it("compiles SCSS, scopes CSS Modules and resolves local and cross-file composes", async () => {
        const { styles, css } = await bundleAsync(false);

        expect(Object.keys(styles).sort()).toEqual(["button", "wide"]);
        const [button, font] = styles.button.split(" ");
        expect(button).toMatch(/button$/);
        expect(font).toMatch(/fontRegular$/);
        // `wide` composes `button`, which itself composes the font class.
        expect(styles.wide.split(" ")).toEqual(expect.arrayContaining([expect.stringMatching(/wide$/), button]));

        expect(css).toContain(`.${button}`);
        expect(css).toContain(`.${font}`);
        expect(css).toMatch(/color:\s*(red|#f00|#ff0000)/);
        expect(css).toMatch(/body\s*\{\s*margin:\s*0/);
    });

    it("minifies the injected CSS when requested", async () => {
        const { sheets } = await bundleAsync(true);

        expect(sheets.length).toBeGreaterThan(0);
        expect(sheets.filter((sheet) => sheet.includes("\n"))).toEqual([]);
        expect(sheets).toContain("body{margin:0}");
    });
});
