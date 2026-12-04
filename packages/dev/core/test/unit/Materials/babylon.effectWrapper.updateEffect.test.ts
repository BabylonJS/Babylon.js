import { NullEngine } from "core/Engines/nullEngine";
import { Effect } from "core/Materials/effect";
import { EffectWrapper } from "core/Materials/effectRenderer";

// EffectWrapper.updateEffect replaces the effect of the wrapper: the replaced one must give back the reference the wrapper took, so
// that it leaves the engine's compiled effects once nothing uses it (#19130)
describe("EffectWrapper.updateEffect", () => {
    const shaderName = "effectWrapperUpdateEffectTest";
    let engine: NullEngine;

    beforeAll(() => {
        Effect.ShadersStore[shaderName + "VertexShader"] = "attribute vec2 position; void main() { gl_Position = vec4(position, 0., 1.); }";
        Effect.ShadersStore[shaderName + "PixelShader"] = "void main() { gl_FragColor = vec4(1.); }";
    });

    afterAll(() => {
        delete Effect.ShadersStore[shaderName + "VertexShader"];
        delete Effect.ShadersStore[shaderName + "PixelShader"];
    });

    beforeEach(() => {
        engine = new NullEngine({ renderWidth: 64, renderHeight: 64, textureSize: 64, deterministicLockstep: false, lockstepMaxSteps: 1 });
    });

    afterEach(() => {
        engine.dispose();
    });

    const createWrapper = (defines: string, useShaderStore = true) =>
        new EffectWrapper({
            engine,
            name: shaderName,
            vertexShader: shaderName,
            fragmentShader: shaderName,
            attributeNames: ["position"],
            uniformNames: [],
            samplerNames: [],
            defines,
            useShaderStore,
        });

    const cachedEffects = () => Object.values((engine as any)._compiledEffects as { [key: string]: Effect });

    it("releases the replaced effect when the defines change", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_B");
        const second = wrapper.effect;
        wrapper.updateEffect("#define VARIANT_C");

        expect(second).not.toBe(first);
        expect(first.isDisposed).toBe(true);
        expect(second.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([wrapper.effect]);
        expect(wrapper.effect._refCount).toBe(1);

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("keeps the effect with a single reference when the defines did not change", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_A");
        wrapper.updateEffect("#define VARIANT_A");

        expect(wrapper.effect).toBe(first);
        expect(first.isDisposed).toBe(false);
        expect(first._refCount).toBe(1);

        wrapper.dispose(true);
        expect(first.isDisposed).toBe(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("does not release an effect another wrapper still uses", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const other = createWrapper("#define VARIANT_A");
        const shared = wrapper.effect;
        expect(other.effect).toBe(shared);

        wrapper.updateEffect("#define VARIANT_B");

        expect(shared.isDisposed).toBe(false);
        expect(shared._refCount).toBe(1);
        expect(cachedEffects()).toContain(shared);

        other.dispose(true);
        expect(shared.isDisposed).toBe(true);
        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("can go back to the defines of a released effect", () => {
        const wrapper = createWrapper("#define VARIANT_A");
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_B");
        wrapper.updateEffect("#define VARIANT_A");

        expect(wrapper.effect).not.toBe(first);
        expect(wrapper.effect.isDisposed).toBe(false);
        expect(wrapper.effect.defines).toContain("VARIANT_A");
        expect(cachedEffects()).toEqual([wrapper.effect]);

        wrapper.dispose(true);
        expect(cachedEffects()).toEqual([]);
    });

    it("releases the replaced effect when the wrapper does not use the shader store", () => {
        const wrapper = createWrapper("#define VARIANT_A", false);
        const first = wrapper.effect;

        wrapper.updateEffect("#define VARIANT_A");

        expect(wrapper.effect).not.toBe(first);
        expect(first.isDisposed).toBe(true);
        expect(wrapper.effect.isDisposed).toBe(false);

        wrapper.dispose(true);
        expect(wrapper.effect).toBeFalsy();
    });
});
