import { describe, expect, it } from "vitest";

import { NodeMaterialBlockConnectionPointTypes } from "core/Materials/Node/Enums/nodeMaterialBlockConnectionPointTypes";
import { NodeMaterialBuildState } from "core/Materials/Node/nodeMaterialBuildState";
import { ShaderLanguage } from "core/Materials/shaderLanguage";

describe("NodeMaterialBuildState", () => {
    const toLinearSpace = (type: NodeMaterialBlockConnectionPointTypes, shaderLanguage: ShaderLanguage) => {
        const state = new NodeMaterialBuildState();
        state.sharedData = { nodeMaterial: { shaderLanguage } } as any;
        return state._toLinearSpace({ type, associatedVariableName: "v" } as any);
    };

    // WGSL has no overloads: each type has its own helper function
    it.each([
        ["Float", NodeMaterialBlockConnectionPointTypes.Float, "toLinearSpace(v)"],
        ["Vector3", NodeMaterialBlockConnectionPointTypes.Vector3, "toLinearSpaceVec3(v)"],
        ["Color3", NodeMaterialBlockConnectionPointTypes.Color3, "toLinearSpaceVec3(v)"],
        ["Vector4", NodeMaterialBlockConnectionPointTypes.Vector4, "toLinearSpaceVec4(v)"],
        ["Color4", NodeMaterialBlockConnectionPointTypes.Color4, "toLinearSpaceVec4(v)"],
    ])("converts a %s to linear space with its WGSL helper", (_name, type, expected) => {
        expect(toLinearSpace(type, ShaderLanguage.WGSL)).toBe(expected);
    });

    it("converts a Color4 to linear space with the overload in GLSL", () => {
        expect(toLinearSpace(NodeMaterialBlockConnectionPointTypes.Color4, ShaderLanguage.GLSL)).toBe("toLinearSpace(v)");
    });
});
