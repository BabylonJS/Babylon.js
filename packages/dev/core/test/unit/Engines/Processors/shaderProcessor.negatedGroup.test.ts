import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { PreProcess } from "core/Engines/Processors/shaderProcessor";
import { ShaderDefineExpression } from "core/Engines/Processors/Expressions/shaderDefineExpression";
import { ShaderDefineArithmeticOperator } from "core/Engines/Processors/Expressions/Operators/shaderDefineArithmeticOperator";

/**
 * The shader preprocessor reads `!(...)` as the negation of the parenthesized group. It used to drop the `!` gathered before an opening
 * parenthesis, so `#if !(X)` was `#if X` and kept the opposite branch.
 */
describe("ShaderProcessor: #if !(...)", () => {
    let engine: NullEngine;

    // the code that remains once the conditions are evaluated with these defines
    function processed(code: string, defines: string[]): string {
        let result = "";
        const options = {
            defines: defines.map((define) => "#define " + define),
            indexParameters: {},
            isFragment: true,
            shouldUseHighPrecisionShader: false,
            supportsUniformBuffers: true,
            shadersRepository: "",
            includesShadersStore: {},
            processor: null,
            version: "",
            platformName: "",
            processingContext: null,
            isNDCHalfZRange: false,
            useReverseDepthBuffer: false,
        };
        PreProcess(code, options as any, (migrated) => (result = migrated), engine);
        return result;
    }

    // whether the branch of the condition is kept (rather than its #else)
    function kept(condition: string, defines: string[]): boolean {
        const code = processed(`#if ${condition}\nkeep_if\n#else\nkeep_else\n#endif\n`, defines);
        return code.includes("keep_if") && !code.includes("keep_else");
    }

    beforeEach(() => {
        engine = new NullEngine();
    });

    afterEach(() => {
        engine.dispose();
    });

    it("negates a define in parentheses", () => {
        expect(kept("!(X)", [])).toBe(true);
        expect(kept("!(X)", ["X"])).toBe(false);
        expect(kept("! (X)", [])).toBe(true);
        expect(kept("! (X)", ["X"])).toBe(false);
    });

    it("negates defined() in parentheses", () => {
        expect(kept("!(defined(X))", [])).toBe(true);
        expect(kept("!(defined(X))", ["X"])).toBe(false);
    });

    it("negates a whole group", () => {
        expect(kept("!(A && B)", [])).toBe(true);
        expect(kept("!(A && B)", ["A"])).toBe(true);
        expect(kept("!(A && B)", ["B"])).toBe(true);
        expect(kept("!(A && B)", ["A", "B"])).toBe(false);
    });

    it("negates a group within && and ||, nested too", () => {
        expect(kept("!(A && B) || C", ["A", "B"])).toBe(false);
        expect(kept("!(A && B) || C", ["A", "B", "C"])).toBe(true);
        expect(kept("!(A && B) || C", ["A"])).toBe(true);
        expect(kept("A || !(B || C)", [])).toBe(true);
        expect(kept("A || !(B || C)", ["C"])).toBe(false);
        expect(kept("A || !(B || C)", ["A", "C"])).toBe(true);
        expect(kept("C && !(A || B)", ["C"])).toBe(true);
        expect(kept("C && !(A || B)", ["B", "C"])).toBe(false);
        // !(A && !(B)) is !A || B
        expect(kept("!(A && !(B))", [])).toBe(true);
        expect(kept("!(A && !(B))", ["A"])).toBe(false);
        expect(kept("!(A && !(B))", ["A", "B"])).toBe(true);
    });

    it("leaves groups without a negation, and !defined(X), as they were", () => {
        expect(kept("(X)", [])).toBe(false);
        expect(kept("(X)", ["X"])).toBe(true);
        expect(kept("X && (Y || Z)", ["X", "Z"])).toBe(true);
        expect(kept("X && (Y || Z)", ["Y", "Z"])).toBe(false);
        expect(kept("!defined(X)", [])).toBe(true);
        expect(kept("!defined(X)", ["X"])).toBe(false);
        expect(kept("!defined(X) && (Y || Z)", ["Y"])).toBe(true);
    });

    it("keeps the reading a literal alone had, as it reads as a define that is not defined: #if !(1) keeps its #else", () => {
        expect(kept("!(1)", [])).toBe(false);
        expect(kept("!(0)", [])).toBe(false);
        expect(kept("!(1) || X", [])).toBe(false);
        expect(kept("!(1) || X", ["X"])).toBe(true);
    });

    it("negates a group that holds a literal", () => {
        expect(kept("!(defined(A) || 0)", [])).toBe(true);
        expect(kept("!(defined(A) || 0)", ["A"])).toBe(false);
        expect(kept("!(A && 0)", ["A"])).toBe(true);
        expect(kept("!(A || 1)", [])).toBe(false);
        expect(kept("!(A || 1)", ["A"])).toBe(false);
        expect(kept("!(A && 1)", [])).toBe(true);
        expect(kept("!(A && 1)", ["A"])).toBe(false);
        // a negated literal too: !0 is 1
        expect(kept("!(A && !0)", [])).toBe(true);
        expect(kept("!(A && !0)", ["A"])).toBe(false);
        expect(kept("!(A || !0)", [])).toBe(false);
        expect(kept("!(A || !1)", [])).toBe(true);
        expect(kept("!(A || !1)", ["A"])).toBe(false);
        // nested: !(0 || !A) is A
        expect(kept("!(0 || !(A))", [])).toBe(false);
        expect(kept("!(0 || !(A))", ["A"])).toBe(true);
    });

    it("gives a literal one value in both polarities under a negation, decimal or hexadecimal", () => {
        // with only B defined, !(!(A || 1) || !(B || 1)) is !(false || false)
        expect(kept("!(!(A || 1) || !(B || 1))", ["B"])).toBe(true);
        expect(kept("!(!(A || 1) || !(B || 1))", [])).toBe(true);
        for (const [one, zero] of [
            ["1", "0"],
            ["0x1", "0x0"],
            ["0X1", "0x00"],
            ["!0", "!1"],
        ]) {
            expect(kept(`!(A || ${one})`, [])).toBe(false);
            expect(kept(`!(A || ${zero})`, [])).toBe(true);
            expect(kept(`!(A && ${one})`, ["A"])).toBe(false);
            expect(kept(`!(A && ${zero})`, ["A"])).toBe(true);
            expect(kept(`!(!(A || ${one}))`, [])).toBe(true);
            expect(kept(`!(!(A || ${zero}))`, [])).toBe(false);
        }
        // a literal alone under another negation is negated by its value: !(!(1)) is 1
        expect(kept("!(!(1))", [])).toBe(true);
        expect(kept("!(!(0x0))", [])).toBe(false);
    });

    it("reads a group under an even count of negations by its value, as the nested form", () => {
        for (const [one, zero] of [
            ["1", "0"],
            ["0x1", "0x0"],
        ]) {
            expect(kept(`!!(A || ${one})`, [])).toBe(kept(`!(!(A || ${one}))`, []));
            expect(kept(`!!(A || ${one})`, [])).toBe(true);
            expect(kept(`!! (A || ${one})`, [])).toBe(true);
            expect(kept(`!!(A || ${zero})`, [])).toBe(false);
            expect(kept(`!!!!(A || ${one})`, [])).toBe(true);
            expect(kept(`!!!(A || ${one})`, [])).toBe(false);
        }
        // a literal alone keeps its old reading as the whole condition, as with one "!"
        expect(kept("!!(1)", [])).toBe(false);
        expect(kept("!!(0)", [])).toBe(false);
    });

    it("does not read the right side when the left one settles the group", () => {
        const evaluate = vi.spyOn(ShaderDefineArithmeticOperator.prototype, "evaluate");
        try {
            expect(kept("!(defined(A) || MODE > 0)", ["A"])).toBe(false);
            expect(kept("!(defined(A) && MODE > 0)", [])).toBe(true);
            expect(evaluate).not.toHaveBeenCalled();
            expect(kept("!(defined(A) || MODE > 0)", ["MODE 1"])).toBe(false);
            expect(evaluate).toHaveBeenCalled();
        } finally {
            evaluate.mockRestore();
        }
    });

    it("keeps neither a comparison that can't be evaluated nor its negation", () => {
        expect(kept("!(MODE == 0)", [])).toBe(false);
        expect(kept("!(MODE == 0)", ["MODE 0"])).toBe(false);
        expect(kept("!(MODE == 0)", ["MODE 1"])).toBe(true);
        expect(kept("!(MODE > 1)", [])).toBe(false);
        expect(kept("!(MODE > 1)", ["MODE 1"])).toBe(true);
        expect(kept("!(MODE > 1)", ["MODE 2"])).toBe(false);
        expect(kept("!(!(MODE == 0))", [])).toBe(false);
        expect(kept("!(!(MODE == 0))", ["MODE 0"])).toBe(true);
        // what else is in the group can settle it
        expect(kept("!(MODE == 0 && A)", [])).toBe(true);
        expect(kept("!(MODE == 0 && A)", ["A"])).toBe(false);
        expect(kept("!(MODE == 0 || A)", [])).toBe(false);
        expect(kept("!(MODE == 0 || A)", ["MODE 1"])).toBe(true);
    });

    it("keeps a group nested deeper than the operator stack (20 slots): 21 pairs of plain parentheses, negated or not", () => {
        const deep = (n: number) => "(".repeat(n) + "A" + ")".repeat(n);
        for (const n of [20, 21, 25]) {
            expect(kept(deep(n), ["A"])).toBe(true);
            expect(kept(deep(n), [])).toBe(false);
            expect(kept("!" + deep(n), ["A"])).toBe(false);
            expect(kept("!" + deep(n), [])).toBe(true);
        }
    });

    it("counts the negations before a group", () => {
        for (const [negations, odd] of [
            ["!", true],
            ["!!", false],
            ["!!!", true],
            ["!!!!", false],
            ["! !", false],
            ["! ! !", true],
        ] as [string, boolean][]) {
            expect(kept(`${negations}(defined(A))`, [])).toBe(odd);
            expect(kept(`${negations}(defined(A))`, ["A"])).toBe(!odd);
        }
    });

    it("writes the negation of a group back in infix", () => {
        const postfix = ShaderDefineExpression.infixToPostfix("!(A && B) || C");
        expect(postfix).toEqual(["A", "B", "&&", "!", "C", "||"]);
        expect(ShaderDefineExpression.postfixToInfix(postfix)).toBe("(!((A&&B))||C)");
        const double = ShaderDefineExpression.infixToPostfix("!!(A && B) || C");
        expect(double).toEqual(["A", "B", "&&", "!!", "C", "||"]);
        expect(ShaderDefineExpression.postfixToInfix(double)).toBe("(!!((A&&B))||C)");
    });
});
