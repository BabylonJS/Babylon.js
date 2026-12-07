import { ShaderDefineExpression } from "../shaderDefineExpression";

/** @internal */
export class ShaderDefineNotOperator extends ShaderDefineExpression {
    public operand: ShaderDefineExpression;

    public override isTrue(preprocessors: { [key: string]: string }): boolean {
        return !this.operand.isTrue(preprocessors);
    }
}
