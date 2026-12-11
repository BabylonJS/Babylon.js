import { ShaderDefineExpression } from "../shaderDefineExpression";

/** @internal */
export class ShaderDefineIsDefinedOperator extends ShaderDefineExpression {
    // an integer literal (decimal or hexadecimal, maybe after "!") has a value under a negation; undefined otherwise
    private readonly _literal: boolean | undefined;

    public constructor(
        public define: string,
        public not: boolean = false
    ) {
        super();
        const literal = /^\s*(!?)\s*(0[xX][0-9a-fA-F]+|\d+)\s*$/.exec(define);
        this._literal = literal ? (Number(literal[2]) !== 0) !== (literal[1] === "!") : undefined;
    }

    public override isTrue(preprocessors: { [key: string]: string }) {
        let condition = preprocessors[this.define] !== undefined;

        if (this.not) {
            condition = !condition;
        }

        return condition;
    }

    public override evaluate(preprocessors: { [key: string]: string }): boolean | undefined {
        // outside a negation a literal keeps its old reading, a define that is not defined (isTrue)
        return this._literal === undefined ? this.isTrue(preprocessors) : this._literal !== this.not;
    }
}
