import { describe, it, expect } from "vitest";
import { ShaderCodeCursor } from "core/Engines/Processors/shaderCodeCursor";

function cursorLines(source: string): string[] {
    const cursor = new ShaderCodeCursor();
    cursor.lines = source.split("\n");
    const lines: string[] = [];
    for (cursor.lineIndex = 0; cursor.currentLine !== undefined; cursor.lineIndex++) {
        lines.push(cursor.currentLine);
    }
    return lines;
}

// The lines as they are written out: a line that goes on joins the next one on its line, with a space
function sourceLines(source: string): string[] {
    const cursor = new ShaderCodeCursor();
    cursor.lines = source.split("\n");
    const lines: string[] = [];
    let goesOn = false;
    for (cursor.lineIndex = 0; cursor.currentLine !== undefined; cursor.lineIndex++) {
        if (goesOn) {
            lines[lines.length - 1] += " " + cursor.currentLine;
        } else {
            lines.push(cursor.currentLine);
        }
        goesOn = cursor.currentLineGoesOn;
    }
    return lines;
}

describe("ShaderCodeCursor", () => {
    it("keeps both semicolons of an empty for loop header", () => {
        expect(cursorLines("for (;;) {")).toEqual(["for (;;", ") {"]);
    });

    it("keeps the semicolon of an empty condition in a for loop header", () => {
        expect(cursorLines("for (int i = 0;; i++) {")).toEqual(["for (int i = 0;;", "i++) {"]);
    });

    it("keeps a for loop header with an empty increment", () => {
        expect(cursorLines("for (int i = 0; i < 10;) {")).toEqual(["for (int i = 0;", "i < 10;", ") {"]);
    });

    it("keeps the empty clauses after a braced initializer", () => {
        expect(cursorLines("for (vec2 v = {0.0, 0.0};;) {}")).toEqual(["for (vec2 v = {0.0, 0.0};;", ") {}"]);
    });

    it("ignores parentheses in comments", () => {
        expect(cursorLines("for (/* ) */;;) {")).toEqual(["for (;;", "/* ) */", ") {"]);
        expect(cursorLines("float a = 1.0; /* ( */;; float b = 2.0;")).toEqual(["float a = 1.0;", "/* ( */;", "float b = 2.0;"]);
        expect(cursorLines("float a = f(1.0); // (;;")).toEqual(["float a = f(1.0);", "// (;;"]);
    });

    it("never moves a semicolon to another line", () => {
        expect(cursorLines("for (\n// note\n;\n;\ni++) {")).toEqual(["for (", "// note", "i++) {"]);
        expect(cursorLines("#define OPEN (\\\n)\n;\nfloat b = 2.0;")).toEqual(["#define OPEN (\\", ")", "float b = 2.0;"]);
        expect(cursorLines("    #define OPEN (\n;\nfloat b = 2.0;")).toEqual(["#define OPEN (", "float b = 2.0;"]);
    });

    it("keeps a for loop header that follows a statement closed on this line", () => {
        expect(cursorLines("consume(\nvalue); for (;;) { break; }")).toEqual(["consume(", "value);", "for (;;", ") { break;", "}"]);
    });

    it("keeps a for loop header that follows a block comment closed on this line", () => {
        expect(cursorLines("/*\n * // */ for (;;) { break; }")).toEqual(["/*", "* // */", "for (;;", ") { break;", "}"]);
    });

    it("still drops empty statements outside parentheses", () => {
        expect(cursorLines("float a = 1.0;; float b = 2.0;")).toEqual(["float a = 1.0;", "float b = 2.0;"]);
    });

    it("keeps a line comment that holds a semicolon in one piece", () => {
        expect(cursorLines("let a = b; // past the border; its copy across")).toEqual(["let a = b;", "// past the border; its copy across"]);
        expect(cursorLines("foo( // first; second")).toEqual(["foo(", "// first; second"]);
    });

    it("still splits the statements before a line comment", () => {
        expect(cursorLines("a = 1; b = 2; // one; two;")).toEqual(["a = 1;", "b = 2;", "// one; two;"]);
    });

    it("does not read a line comment inside a block comment", () => {
        expect(cursorLines("/* // */ a = 1; b = 2;")).toEqual(["/* // */", "a = 1;", "b = 2;"]);
    });

    it("keeps the semicolon of an empty statement after a comment", () => {
        expect(cursorLines("if (tint < 0.0)\n/* intentionally empty */;\ncolor = vec4(1.0);")).toEqual(["if (tint < 0.0)", "/* intentionally empty */;", "color = vec4(1.0);"]);
        expect(cursorLines("if (tint < 0.0) /* intentionally\nempty */ ;\ncolor = vec4(1.0);")).toEqual(["if (tint < 0.0)", "/* intentionally", "empty */;", "color = vec4(1.0);"]);
    });

    it("keeps a directive, indented or not, and the lines it goes on to whole, a statement at a time", () => {
        for (const indent of ["", "    "]) {
            const source = `${indent}#define PICK(c) \\\n    /* choose; the color */ \\\n    a = c; b = c; \\\n    vec4(c)\nx = 1; y = 2;`;
            expect(cursorLines(source)).toEqual(["#define PICK(c) \\", "/* choose; the color */", "\\", "a = c;", "b = c;", "\\", "vec4(c)", "x = 1;", "y = 2;"]);
            expect(sourceLines(source)).toEqual(["#define PICK(c) \\", "/* choose; the color */ \\", "a = c; b = c; \\", "vec4(c)", "x = 1;", "y = 2;"]);
        }
    });

    it("reads a statement without the comments inside it", () => {
        const cursor = new ShaderCodeCursor();
        cursor.lines = ["const VALUE = 1.0 /* uniform tint:; */ + 2.0; // note", "/* #if FOO */"];
        const read: string[][] = [];
        for (cursor.lineIndex = 0; cursor.currentLine !== undefined; cursor.lineIndex++) {
            read.push([cursor.currentLine, cursor.currentCode]);
        }
        expect(read).toEqual([
            ["const VALUE = 1.0 /* uniform tint:; */ + 2.0;", "const VALUE = 1.0   + 2.0;"],
            ["// note", ""],
            ["/* #if FOO */", ""],
        ]);
    });
});
