import { describe, expect, it } from "vitest";
import { type Effect } from "core/Materials/effect";
import { EffectFallbacks } from "core/Materials/effectFallbacks";

describe("EffectFallbacks.reduce", () => {
    const effect = {} as Effect;

    function reduceOnce(defines: string, ...fallbackDefines: string[]) {
        const fallbacks = new EffectFallbacks();
        for (const define of fallbackDefines) {
            fallbacks.addFallback(0, define);
        }
        return fallbacks.reduce(defines, effect);
    }

    it("removes the whole directive of a define that has a value", () => {
        expect(reduceOnce("#define GREEN\n#define BROKEN 1\n", "BROKEN")).toBe("#define GREEN\n");
    });

    it("leaves a define whose name starts with the removed one", () => {
        expect(reduceOnce("#define BROKEN_EXTRA\n#define BROKEN\n#define GREEN", "BROKEN")).toBe("#define BROKEN_EXTRA\n#define GREEN");
        expect(reduceOnce("#define SHADOW10\n#define GREEN", "SHADOW1")).toBe("#define SHADOW10\n#define GREEN");
    });

    it("removes every define of the rank", () => {
        expect(reduceOnce("#define FOG\n#define GREEN\n#define POINTSIZE", "POINTSIZE", "FOG")).toBe("#define GREEN");
    });

    it("keeps a multiline block comment that a bare define opens", () => {
        expect(reduceOnce("#define GREEN\n#define BROKEN /* starts here\nstill a comment\n*/\n#define BLUE", "BROKEN")).toBe(
            "#define GREEN\n/* starts here\nstill a comment\n*/\n#define BLUE"
        );
    });

    it("keeps the block comment after a define's value, which may contain a slash", () => {
        expect(reduceOnce("#define BROKEN 1.0/2.0 /* note\n*/\n#define GREEN", "BROKEN")).toBe("/* note\n*/\n#define GREEN");
        expect(reduceOnce("#define BROKEN /* before */ 1 /* after\n*/\n#define GREEN", "BROKEN")).toBe("/* after\n*/\n#define GREEN");
    });

    it("removes the comments that end on a define's line with it", () => {
        expect(reduceOnce("#define BROKEN 2 // not a block /*\n#define GREEN", "BROKEN")).toBe("#define GREEN");
        expect(reduceOnce("#define BROKEN /* closed */ 1\n#define GREEN", "BROKEN")).toBe("#define GREEN");
    });

    it("removes a define inside a block comment, keeping only the end of the comment", () => {
        expect(reduceOnce("/* commented out\n#define BROKEN BROKEN */ /* reopened\n*/\n#define GREEN", "BROKEN")).toBe("/* commented out\n*/ /* reopened\n*/\n#define GREEN");
        expect(reduceOnce("/*\n#define BROKEN BROKEN\n*/\n#define BROKEN", "BROKEN")).toBe("/*\n*/");
    });

    it("removes a define after block comments that close on its line, which GLSL reads as whitespace, and keeps the comments", () => {
        expect(reduceOnce("/* optional path */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* optional path */\n#define GREEN");
        expect(reduceOnce("\t/* a */ /* b *//**/  #define BROKEN 1 /* opens\n*/\n#define GREEN", "BROKEN")).toBe("\t/* a */ /* b *//**/ /* opens\n*/\n#define GREEN");
        expect(reduceOnce("/* optional path */ #define BROKEN_EXTRA\n#define GREEN", "BROKEN")).toBe("/* optional path */ #define BROKEN_EXTRA\n#define GREEN");
    });

    it("removes a define after the end of a block comment that an earlier line opens, and keeps the comment", () => {
        expect(reduceOnce("/* note\nstill a note */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* note\nstill a note */\n#define GREEN");
        expect(reduceOnce("/* note\n*/ /* more */ #define BROKEN /* reopened\n*/\n#define GREEN", "BROKEN")).toBe("/* note\n*/ /* more */ /* reopened\n*/\n#define GREEN");
    });

    it("removes either directive of a line that starts in a block comment, and keeps the other", () => {
        // A define inside the comment, which Babylon's preprocessor reads, before one after the end of the comment, which the driver reads.
        expect(reduceOnce("/* note\n#define BROKEN */ #define GREEN\n#define BLUE", "BROKEN")).toBe("/* note\n*/ #define GREEN\n#define BLUE");
        expect(reduceOnce("/* note\n#define GREEN */ #define BROKEN\n#define BLUE", "BROKEN")).toBe("/* note\n#define GREEN */\n#define BLUE");
        expect(reduceOnce("/* note\n#define BROKEN */ #define BROKEN 2 /* reopened\n*/\n#define BLUE", "BROKEN")).toBe("/* note\n*/ /* reopened\n*/\n#define BLUE");
    });

    it("removes the text of a comment that a line continues when Babylon's preprocessor would read it as the removed define", () => {
        // Babylon's preprocessor reads the first word of each line as a define, so "BROKEN */" would still define BROKEN.
        expect(reduceOnce("/* optional feature\nBROKEN */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* optional feature\n*/\n#define GREEN");
        expect(reduceOnce("/* note\nBROKEN is optional\n*/\n#define BROKEN\n#define GREEN", "BROKEN")).toBe("/* note\n*/\n#define GREEN");
        expect(reduceOnce("/* note\nBROKEN_EXTRA is optional */ #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* note\nBROKEN_EXTRA is optional */\n#define GREEN");
    });

    it("keeps the empty lines of the defines, in a block comment or not", () => {
        expect(reduceOnce("#define GREEN\n\n/* note\n\n*/\n#define BROKEN", "BROKEN")).toBe("#define GREEN\n\n/* note\n\n*/");
    });

    it("leaves a define in a block comment that its line opens, and one after other text", () => {
        expect(reduceOnce("/* #define BROKEN */\n#define GREEN", "BROKEN")).toBe("/* #define BROKEN */\n#define GREEN");
        expect(reduceOnce("/* a */ x #define BROKEN\n#define GREEN", "BROKEN")).toBe("/* a */ x #define BROKEN\n#define GREEN");
    });
});
