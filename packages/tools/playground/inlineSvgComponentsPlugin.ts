import { readFile } from "fs/promises";
import path from "path";
import { type Plugin } from "vite";

// `import Icon from "./icon.svg"` yields a React component rendering the SVG inline, so it can be
// styled with CSS (e.g. `currentColor`). Ids and class names are prefixed per file so the <style>
// blocks and references of several inlined SVGs cannot collide.

const SvgAttributeNames: Record<string, string> = { class: "className", "xmlns:xlink": "xmlnsXlink", "xml:space": "xmlSpace" };

function toReactAttributeName(name: string): string {
    if (SvgAttributeNames[name]) {
        return SvgAttributeNames[name];
    }
    return name.startsWith("data-") || name.startsWith("aria-") ? name : name.replace(/[-:]([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function DecodeXmlEntities(value: string): string {
    const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
    return value.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (entity, body: string) => {
        if (body.startsWith("#x")) {
            return String.fromCodePoint(parseInt(body.slice(2), 16));
        }
        if (body.startsWith("#")) {
            return String.fromCodePoint(parseInt(body.slice(1), 10));
        }
        return named[body] ?? entity;
    });
}

/**
 * Creates a Vite plugin that turns `*.svg` imports into React components rendering the SVG inline.
 * @returns The Vite plugin.
 */
export function InlineSvgComponentsPlugin(): Plugin {
    return {
        name: "inline-svg-components",
        enforce: "pre",
        async load(id) {
            if (!id.endsWith(".svg")) {
                return null;
            }
            const prefix = path.basename(id).replace(/[^\w-]/g, "_") + "__";
            // Only the root element's content is rendered, so anything outside it (XML declaration,
            // leading comments) is ignored; comments inside it are inert in the inlined markup.
            const prefixed = (name: string, value: string): string => {
                if (name === "id") {
                    return prefix + value;
                }
                if (name === "class") {
                    return value
                        .trim()
                        .split(/\s+/)
                        .map((className) => prefix + className)
                        .join(" ");
                }
                return value.startsWith("#") ? `#${prefix}${value.slice(1)}` : value;
            };
            const svg = (await readFile(id, "utf8"))
                .replace(/(\s)(id|class|href|xlink:href)\s*=\s*(["'])([\s\S]*?)\3/g, (_, space: string, name: string, quote: string, value: string) => {
                    return `${space}${name}=${quote}${prefixed(name, value)}${quote}`;
                })
                .replace(/url\(\s*(["']?)#([^)"'\s]+)\1\s*\)/g, `url(#${prefix}$2)`)
                .replace(
                    /(<style[^>]*>)([\s\S]*?)(<\/style>)/g,
                    (_, open: string, css: string, close: string) => open + css.replace(/\.(-?[_a-zA-Z][\w-]*)/g, `.${prefix}$1`) + close
                );
            const match = /<svg\b([^>]*)>([\s\S]*)<\/svg>/.exec(svg);
            if (!match) {
                this.error(`Could not parse ${id} as an SVG document.`);
            }
            const attributes: Record<string, string | Record<string, string>> = {};
            const attributePattern = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
            // Every root attribute must be understood, so unsupported syntax fails the build instead of being dropped.
            const unparsed = match[1].replace(attributePattern, "").replace(/\/$/, "").trim();
            if (unparsed) {
                this.error(`Unsupported attribute syntax on the root <svg> element of ${id}: ${unparsed}`);
            }
            for (const [, name, doubleQuoted, singleQuoted] of match[1].matchAll(attributePattern)) {
                const value = DecodeXmlEntities(doubleQuoted ?? singleQuoted);
                // React expects `style` as an object of camelCased properties.
                attributes[toReactAttributeName(name)] =
                    name === "style"
                        ? Object.fromEntries(
                              value
                                  .split(";")
                                  .map((declaration) => declaration.split(":").map((part) => part.trim()))
                                  .filter(([property, propertyValue]) => property && propertyValue)
                                  .map(([property, propertyValue]) => [property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), propertyValue])
                          )
                        : value;
            }
            return `import { createElement } from "react";
const attributes = ${JSON.stringify(attributes)};
const markup = ${JSON.stringify(match[2])};
export default function SvgComponent(props) {
    return createElement("svg", { ...attributes, ...props, dangerouslySetInnerHTML: { __html: markup } });
}`;
        },
    };
}
