import { ShaderDefineExpression } from "../shaderDefineExpression";

/** @internal */
export class ShaderDefineOrOperator extends ShaderDefineExpression {
    public leftOperand: ShaderDefineExpression;
    public rightOperand: ShaderDefineExpression;

    public override isTrue(preprocessors: { [key: string]: string }): boolean {
        return this.leftOperand.isTrue(preprocessors) || this.rightOperand.isTrue(preprocessors);
    }

    public override evaluate(preprocessors: { [key: string]: string }): boolean | undefined {
        const left = this.leftOperand.evaluate(preprocessors),
            right = this.rightOperand.evaluate(preprocessors);
        return left === true || right === true ? true : left === undefined || right === undefined ? undefined : false;
    }
}
