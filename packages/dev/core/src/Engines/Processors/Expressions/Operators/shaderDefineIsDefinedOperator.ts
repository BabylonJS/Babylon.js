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
        // a literal reads as a define that is not defined, but only 0 is false
        const literal = parseInt(this.define);
        return isNaN(literal) ? !this.isTrue(preprocessors) : literal === 0;
    }
}
