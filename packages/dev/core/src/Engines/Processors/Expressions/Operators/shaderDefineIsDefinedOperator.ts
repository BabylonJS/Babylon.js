import { ShaderDefineExpression } from "../shaderDefineExpression";

/** @internal */
export class ShaderDefineIsDefinedOperator extends ShaderDefineExpression {
    public constructor(
        public define: string,
        public not: boolean = false
    ) {
        super();
    }

    public override isTrue(preprocessors: { [key: string]: string }) {
        let condition = preprocessors[this.define] !== undefined;

        if (this.not) {
            condition = !condition;
        }

        return condition;
    }

    public override isFalse(preprocessors: { [key: string]: string }) {
        // a literal reads as a define that is not defined, but only 0 and !1 are false
        const literal = /^\s*(!?)\s*(\d+)\s*$/.exec(this.define);
        return literal ? (parseInt(literal[2]) === 0) !== (literal[1] === "!") : !this.isTrue(preprocessors);
    }
}
