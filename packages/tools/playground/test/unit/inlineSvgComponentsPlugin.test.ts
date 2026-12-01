import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { InlineSvgComponentsPlugin } from "../../inlineSvgComponentsPlugin";

describe("InlineSvgComponentsPlugin", () => {
    let dir: string;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "inline-svg-"));
    });

    afterEach(() => {
        fs.rmSync(dir, { recursive: true, force: true });
    });

    async function loadAsync(fileName: string, svg: string): Promise<{ attributes: Record<string, unknown>; markup: string }> {
        const file = path.join(dir, fileName);
        fs.writeFileSync(file, svg);
        const plugin = InlineSvgComponentsPlugin();
        const context = {
            error: (message: string) => {
                throw new Error(message);
            },
        };
        const code = (await (plugin.load as (this: unknown, id: string) => Promise<string>).call(context, file)) as string;
        const attributes = JSON.parse(/const attributes = (.*);\n/.exec(code)![1]);
        const markup = JSON.parse(/const markup = (.*);\n/.exec(code)![1]);
        return { attributes, markup };
    }

    it("prefixes multiline class attributes consistently with their style selectors", async () => {
        const { markup } = await loadAsync(
            "icon.svg",
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><style>.a{fill:red}.b{stroke:blue}</style><rect class="a\n    b" id="r"/><use href="#r"/></svg>'
        );

        expect(markup).toContain("<style>.icon_svg__a{fill:red}.icon_svg__b{stroke:blue}</style>");
        expect(markup).toMatch(/class="icon_svg__a icon_svg__b"/);
        expect(markup).toContain('id="icon_svg__r"');
        expect(markup).toContain('href="#icon_svg__r"');
    });

    it("parses quoted and spaced root attributes and converts them for React", async () => {
        const { attributes } = await loadAsync(
            "root.svg",
            `<svg xmlns="http://www.w3.org/2000/svg" viewBox = '0 0 10 5' class="x" aria-label="a &amp; b" style="fill: red; stroke-width: 2"></svg>`
        );

        expect(attributes).toEqual({
            xmlns: "http://www.w3.org/2000/svg",
            viewBox: "0 0 10 5",
            className: "root_svg__x",
            "aria-label": "a & b",
            style: { fill: "red", strokeWidth: "2" },
        });
    });

    it("fails on unsupported root attribute syntax", async () => {
        await expect(loadAsync("bad.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox=0 0 1 1></svg>')).rejects.toThrow(/Unsupported attribute syntax/);
    });
});
