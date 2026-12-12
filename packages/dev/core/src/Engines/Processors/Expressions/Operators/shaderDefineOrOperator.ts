import { ShaderDefineExpression } from "../shaderDefineExpression";

/** @internal */
export class ShaderDefineOrOperator extends ShaderDefineExpression {
    public leftOperand: ShaderDefineExpression;
    public rightOperand: ShaderDefineExpression;

    public override isTrue(preprocessors: { [key: string]: string }): boolean {
        return this.leftOperand.isTrue(preprocessors) || this.rightOperand.isTrue(preprocessors);
    }

    public override evaluate(preprocessors: { [key: string]: string }): boolean | undefined {
        // the left side can settle it, and then the right one is not read
        const left = this.leftOperand.evaluate(preprocessors);
        if (left === true) {
            return true;
        }
        const right = this.rightOperand.evaluate(preprocessors);
        return right === true ? true : left === undefined || right === undefined ? undefined : false;
    }
}
