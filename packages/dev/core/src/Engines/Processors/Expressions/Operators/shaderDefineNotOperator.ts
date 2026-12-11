import { ShaderDefineExpression } from "../shaderDefineExpression";

/** @internal */
export class ShaderDefineNotOperator extends ShaderDefineExpression {
    public operand: ShaderDefineExpression;

    /** A literal alone in the group: as the whole condition it keeps its old reading, #if !(1) as #if 1 */
    public literalAlone = false;

    public override isTrue(preprocessors: { [key: string]: string }): boolean {
        return this.literalAlone ? this.operand.isTrue(preprocessors) : this.operand.evaluate(preprocessors) === false;
    }

    public override evaluate(preprocessors: { [key: string]: string }): boolean | undefined {
        const value = this.operand.evaluate(preprocessors);
        return value === undefined ? undefined : !value;
    }
}
