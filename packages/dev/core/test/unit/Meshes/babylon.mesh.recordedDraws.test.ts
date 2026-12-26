import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "core/Engines/nullEngine";
import { Scene, type SceneOptions } from "core/scene";
import { FreeCamera } from "core/Cameras/freeCamera";
import { HemisphericLight } from "core/Lights/hemisphericLight";
import { DirectionalLight } from "core/Lights/directionalLight";
import { CascadedShadowGenerator } from "core/Lights/Shadows/cascadedShadowGenerator";
import { ShadowGenerator } from "core/Lights/Shadows/shadowGenerator";
import { Matrix, Vector3 } from "core/Maths/math.vector";
import { MeshBuilder } from "core/Meshes/meshBuilder";
import "core/Meshes/thinInstanceMesh";
import "core/Meshes/instancedMesh";
import { VertexBuffer } from "core/Buffers/buffer";
// the alignment of vertex buffers to 4 bytes, which WebGPU uses (effectiveBuffer, effectiveByteOffset, effectiveByteStride)
import "core/Buffers/buffer.align";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MaterialDefines } from "core/Materials/materialDefines";
import { RawTexture } from "core/Materials/Textures/rawTexture";
import { InternalTexture, InternalTextureSource } from "core/Materials/Textures/internalTexture";
import { DrawWrapper } from "core/Materials/drawWrapper";
import { ShaderMaterial } from "core/Materials/shaderMaterial";
import { type Material } from "core/Materials/material";
import { MaterialPluginBase } from "core/Materials/materialPluginBase";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { type AbstractEngine } from "core/Engines/abstractEngine";
import { WebGPUEngine } from "core/Engines/webgpuEngine.pure";
import { Observable } from "core/Misc/observable";
import { RenderingGroup } from "core/Rendering/renderingGroup";
import { SpriteSceneComponent } from "core/Sprites/spriteSceneComponent";
import { UniformBuffer } from "core/Materials/uniformBuffer";
import { ShaderLanguage } from "core/Materials/shaderLanguage";
import { Constants } from "core/Engines/constants";
import { type Effect } from "core/Materials/effect";
import { type Mesh } from "core/Meshes/mesh";
import { AbstractMesh } from "core/Meshes/abstractMesh";
import { type SubMesh } from "core/Meshes/subMesh";
import { type Light } from "core/Lights/light";
import { FrameGraph } from "core/FrameGraph/frameGraph";
import { FrameGraphGeometryRendererTask } from "core/FrameGraph/Tasks/Rendering/geometryRendererTask";
import { MaterialHelperGeometryRendering } from "core/Materials/materialHelper.geometryrendering";
import { NodeMaterial } from "core/Materials/Node/nodeMaterial";
import { NodeMaterialBlock } from "core/Materials/Node/nodeMaterialBlock";
import { type NodeMaterialBuildState } from "core/Materials/Node/nodeMaterialBuildState";
import { NodeMaterialBlockTargets } from "core/Materials/Node/Enums/nodeMaterialBlockTargets";
import { NodeMaterialBlockConnectionPointTypes } from "core/Materials/Node/Enums/nodeMaterialBlockConnectionPointTypes";
import { NodeMaterialSystemValues } from "core/Materials/Node/Enums/nodeMaterialSystemValues";
import { TextureBlock } from "core/Materials/Node/Blocks/Dual/textureBlock";
import { LightBlock } from "core/Materials/Node/Blocks/Dual/lightBlock";
import { PBRMetallicRoughnessBlock } from "core/Materials/Node/Blocks/PBR/pbrMetallicRoughnessBlock";
import { InputBlock } from "core/Materials/Node/Blocks/Input/inputBlock";
import { TransformBlock } from "core/Materials/Node/Blocks/transformBlock";
import { VertexOutputBlock } from "core/Materials/Node/Blocks/Vertex/vertexOutputBlock";
import { FragmentOutputBlock } from "core/Materials/Node/Blocks/Fragment/fragmentOutputBlock";

import "core/Engines/AbstractEngine/abstractEngine.alpha";
import "core/Engines/Extensions/engine.multiRender";
import "core/Lights/Shadows/shadowGeneratorSceneComponent";
// the shaders a shadow generator imports when it is created: an import still pending at teardown fails the run
import "core/Shaders/shadowMap.fragment";
import "core/Shaders/shadowMap.vertex";
import "core/Shaders/depthBoxBlur.fragment";
import "core/Shaders/ShadersInclude/shadowMapFragmentSoftTransparentShadow";
// the shaders a full draw of the mesh's material compiles, which its readiness check waits for
import "core/Shaders/default.vertex";
import "core/Shaders/default.fragment";

/**
 * What a draw recorded by a snapshot is checked against before it is encoded again without binding (Mesh._isRecordedDrawUnchanged):
 * everything outside of its per-draw values, which the engine compares (stubbed here: a NullEngine has no leftover uniform buffer).
 */
describe("Mesh recorded draws", () => {
    let engine: NullEngine;
    let scene: Scene;
    let mesh: Mesh;
    let subMesh: SubMesh;
    let material: StandardMaterial;
    let light: Light;
    let drawWrapper: DrawWrapper;
    let sameValues: boolean;

    // a full draw of the frame: the engine's states kept before the bind, the lights bound and the draw kept as recorded
    function fullDraw(): void {
        engine._keepInheritedState(drawWrapper);
        light._renderId = scene.getRenderId();
        mesh._keepRecordedDraw(drawWrapper, subMesh, material, mesh, true);
    }

    function unchanged(): boolean {
        return mesh._isRecordedDrawUnchanged(drawWrapper, subMesh, material, mesh, true);
    }

    function nextFrame(): void {
        engine.endFrame();
        scene.incrementRenderId();
    }

    // a textured box lit by a hemispheric light, and the draw wrapper of its recorded draw
    function createScene(options?: SceneOptions): void {
        scene = new Scene(engine, options);
        new FreeCamera("camera", new Vector3(0, 0, -10), scene);
        light = new HemisphericLight("light", new Vector3(0, 1, 0), scene);
        mesh = MeshBuilder.CreateBox("box", {}, scene);
        material = new StandardMaterial("material", scene);
        material.diffuseTexture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        mesh.material = material;
        subMesh = mesh.subMeshes[0];
        drawWrapper = new DrawWrapper(engine);
        drawWrapper.effect = {} as any;
    }

    beforeEach(() => {
        engine = new NullEngine();
        createScene();
        sameValues = true;
        vi.spyOn(engine, "_canKeepRecordedDraw").mockReturnValue(true);
        vi.spyOn(engine, "_hasSameDrawValues").mockImplementation(() => sameValues);
        fullDraw();
    });

    afterEach(() => {
        engine.dispose();
        // a spy on a prototype (RenderingGroup.render) would stay for the tests after it
        vi.restoreAllMocks();
    });

    it("is unchanged when nothing changed", () => {
        expect(unchanged()).toBe(true);
    });

    it("sees the per-draw values the engine compares", () => {
        sameValues = false;
        expect(unchanged()).toBe(false);
    });

    it("needs a full draw of the same material and effect in the frame", () => {
        nextFrame();
        light._renderId = scene.getRenderId();
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("needs that full draw in its own pass and view, whose scene uniform buffer it binds, without any domain", () => {
        expect(unchanged()).toBe(true);
        // another render target with the same material and effect: its object renderer binds its own scene uniform buffer, whose
        // values (its camera's) the full draw of the first one did not bind. Its draw needs a full draw of its own in the frame
        const firstView = scene.getSceneUniformBuffer();
        scene.setSceneUniformBuffer(scene.createSceneUniformBuffer("second render target"));
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        // and the first render target, rendered again (another camera order, say), needs one again too
        scene.setSceneUniformBuffer(firstView);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("sees a moved mesh and a changed visibility", () => {
        mesh.position.x = 1;
        mesh.computeWorldMatrix(true);
        expect(unchanged()).toBe(false);
        fullDraw();
        mesh.visibility = 0.5;
        expect(unchanged()).toBe(false);
    });

    it("sees a dirty material", () => {
        material.markAsDirty(StandardMaterial.TextureDirtyFlag);
        expect(unchanged()).toBe(false);
    });

    it("is not encoded again through a shader hot swap, and is again once the new effect is drawn in full", () => {
        // the defines as the full draw left them: processed
        const defines = new MaterialDefines();
        defines.markAsProcessed();
        subMesh.materialDefines = defines;
        expect(unchanged()).toBe(true);

        // a frame of hot swapping (StandardMaterial.isReadyForSubMesh): the previous effect draws in full while the new one
        // compiles, and the defines stay unprocessed
        nextFrame();
        defines.markAsUnprocessed();
        fullDraw();
        expect(unchanged()).toBe(false);

        // the new effect compiled: the defines are processed and the sub mesh gets the new effect. Another draw of the material,
        // still on the previous effect, keeps its reference of the frame, which is not the new effect's
        nextFrame();
        light._renderId = scene.getRenderId();
        material._keepRecordedDrawReference(drawWrapper.effect!, new DrawWrapper(engine));
        defines.markAsProcessed();
        drawWrapper.setEffect({} as Effect);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("sees the light cap of a node material changed after a draw of another mesh, which doesn't mark the material dirty (A and B share it)", async () => {
        // A node material lit by the light of the meshes, through a light block, with a cap of one light
        const node = new NodeMaterial("node", scene);
        const lightBlock = new LightBlock("light");
        const position = new InputBlock("position");
        position.setAsAttribute("position");
        const normal = new InputBlock("normal");
        normal.setAsAttribute("normal");
        const world = new InputBlock("world");
        world.setAsSystemValue(NodeMaterialSystemValues.World);
        const viewProjection = new InputBlock("viewProjection");
        viewProjection.setAsSystemValue(NodeMaterialSystemValues.ViewProjection);
        const worldPosition = new TransformBlock("worldPosition");
        position.output.connectTo(worldPosition.vector);
        world.output.connectTo(worldPosition.transform);
        worldPosition.output.connectTo(lightBlock.worldPosition);
        const worldNormal = new TransformBlock("worldNormal");
        normal.output.connectTo(worldNormal.vector);
        world.output.connectTo(worldNormal.transform);
        worldNormal.output.connectTo(lightBlock.worldNormal);
        const clipPosition = new TransformBlock("clipPosition");
        worldPosition.output.connectTo(clipPosition.vector);
        viewProjection.output.connectTo(clipPosition.transform);
        const vertexOutput = new VertexOutputBlock("vertexOutput");
        clipPosition.output.connectTo(vertexOutput.vector);
        const fragmentOutput = new FragmentOutputBlock("fragmentOutput");
        lightBlock.diffuseOutput.connectTo(fragmentOutput.rgb);
        node.addOutputNode(vertexOutput);
        node.addOutputNode(fragmentOutput);
        const built = new Promise<void>((resolve, reject) => {
            node.onBuildObservable.addOnce(() => resolve());
            node.onBuildErrorObservable.addOnce((error) => reject(new Error(error)));
        });
        node.build();
        await built;
        node.maxSimultaneousLights = 1;

        const a = mesh;
        const b = MeshBuilder.CreateBox("B", {}, scene);
        a.material = node;
        b.material = node;
        const readyAsync = async (drawn: Mesh) => {
            for (let attempt = 0; attempt < 1000 && !node.isReadyForSubMesh(drawn, drawn.subMeshes[0]); attempt++) {
                await new Promise((resolve) => setTimeout(resolve, 1));
            }
            expect(node.isReadyForSubMesh(drawn, drawn.subMeshes[0])).toBe(true);
            return drawn.subMeshes[0].effect!;
        };
        // a full draw of the mesh, as fullDraw
        const draw = (drawn: Mesh) => {
            const drawnWrapper = drawn.subMeshes[0]._drawWrapper;
            engine._keepInheritedState(drawnWrapper);
            light._renderId = scene.getRenderId();
            drawn._keepRecordedDraw(drawnWrapper, drawn.subMeshes[0], node, drawn, true);
        };
        const replays = (drawn: Mesh) => drawn._isRecordedDrawUnchanged(drawn.subMeshes[0]._drawWrapper, drawn.subMeshes[0], node, drawn, true);

        // Both draws are recorded with the effect for the light: B's is encoded again, also after setting the same cap
        expect((await readyAsync(a)).defines).toContain("#define LIGHT0\n");
        expect((await readyAsync(b)).defines).toContain("#define LIGHT0\n");
        draw(a);
        draw(b);
        expect(replays(b)).toBe(true);
        node.maxSimultaneousLights = 1;
        expect(replays(b)).toBe(true);

        // Lowering the cap in the pass: B's effect is for the light, which a full bind no longer binds. Setting the cap back before
        // anything is drawn again leaves B's effect matching it
        node.maxSimultaneousLights = 0;
        expect(replays(b)).toBe(false);
        node.maxSimultaneousLights = 1;
        expect(replays(b)).toBe(true);

        // Lowering it for the next pass: A is drawn in full with the effect without the light, B is not encoded again until its own
        // readiness check gives it that effect
        node.maxSimultaneousLights = 0;
        nextFrame();
        expect((await readyAsync(a)).defines).not.toContain("#define LIGHT0\n");
        draw(a);
        expect(replays(b)).toBe(false);
        expect((await readyAsync(b)).defines).not.toContain("#define LIGHT0\n");
        draw(b);
        expect(replays(b)).toBe(true);

        // and raising it back, the same way
        node.maxSimultaneousLights = 1;
        nextFrame();
        expect((await readyAsync(a)).defines).toContain("#define LIGHT0\n");
        draw(a);
        expect(replays(b)).toBe(false);
        expect((await readyAsync(b)).defines).toContain("#define LIGHT0\n");
        draw(b);
        expect(replays(b)).toBe(true);
    });

    it("sees a texture that swaps its GPU texture without dirtying the material, even between two passes of a frame", () => {
        // a later frame: another draw of the material binds (the reference of the frame) and the lights are bound
        const reference = new DrawWrapper(engine);
        reference.effect = drawWrapper.effect;
        const laterFrame = () => {
            nextFrame();
            light._renderId = scene.getRenderId();
            material._keepRecordedDrawReference(drawWrapper.effect!, reference);
        };
        laterFrame();
        expect(unchanged()).toBe(true);
        const texture = material.diffuseTexture as RawTexture;
        const other = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        expect(texture._texture).not.toBe(other._texture);
        const internal = texture._texture;
        texture._texture = other._texture;
        other._texture = internal;
        expect(unchanged()).toBe(false);
        // a texture set in the frame is listed at once
        material.diffuseTexture = other;
        fullDraw();
        expect(unchanged()).toBe(true);
        other._texture = texture._texture;
        expect(unchanged()).toBe(false);
    });

    it("sees the sampler of a texture of the material, which a bind sets and whose changes do not dirty the material", () => {
        const texture = material.diffuseTexture!;
        const internal = texture.getInternalTexture()!;
        const changes: Array<() => () => void> = [
            () => {
                const wrapU = texture.wrapU;
                texture.wrapU = Constants.TEXTURE_MIRROR_ADDRESSMODE;
                return () => (texture.wrapU = wrapU);
            },
            () => {
                const wrapV = texture.wrapV;
                texture.wrapV = Constants.TEXTURE_MIRROR_ADDRESSMODE;
                return () => (texture.wrapV = wrapV);
            },
            () => {
                const wrapR = texture.wrapR;
                texture.wrapR = Constants.TEXTURE_MIRROR_ADDRESSMODE;
                return () => (texture.wrapR = wrapR);
            },
            () => {
                const level = texture.anisotropicFilteringLevel;
                texture.anisotropicFilteringLevel = level + 4;
                return () => (texture.anisotropicFilteringLevel = level);
            },
            // the filtering of its GPU texture, as updateSamplingMode sets it
            () => {
                const samplingMode = internal.samplingMode;
                internal.samplingMode = Constants.TEXTURE_NEAREST_SAMPLINGMODE;
                return () => (internal.samplingMode = samplingMode);
            },
        ];
        for (const change of changes) {
            fullDraw();
            expect(unchanged()).toBe(true);
            const restore = change();
            expect(unchanged()).toBe(false);
            restore();
        }
    });

    it("sees a texture a shader material sets or removes in the frame, which only changes its dictionary of textures", () => {
        const shaderMaterial = new ShaderMaterial("shader", scene, "default", { shaderLanguage: ShaderLanguage.WGSL });
        const texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        shaderMaterial.setTexture("diffuseSampler", texture);
        mesh.material = shaderMaterial;
        const shaderFullDraw = () => {
            engine._keepInheritedState(drawWrapper);
            light._renderId = scene.getRenderId();
            mesh._keepRecordedDraw(drawWrapper, subMesh, shaderMaterial, mesh, true);
        };
        const shaderUnchanged = () => mesh._isRecordedDrawUnchanged(drawWrapper, subMesh, shaderMaterial, mesh, true);
        // the full draw of the frame lists the material's textures
        shaderFullDraw();
        expect(shaderUnchanged()).toBe(true);

        // replaced in the same frame: the draw binds the material again
        const other = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
        shaderMaterial.setTexture("diffuseSampler", other);
        expect(shaderUnchanged()).toBe(false);
        shaderFullDraw();
        expect(shaderUnchanged()).toBe(true);
        // set again with the texture it has: nothing changed
        shaderMaterial.setTexture("diffuseSampler", other);
        expect(shaderUnchanged()).toBe(true);
        shaderMaterial.removeTexture("diffuseSampler");
        expect(shaderUnchanged()).toBe(false);
    });

    it("sees a value or a define a shader material sets in the frame, after the full draw it is compared with", () => {
        const shaderMaterial = new ShaderMaterial("shader", scene, "default", { shaderLanguage: ShaderLanguage.WGSL });
        shaderMaterial.setFloat("value", 1);
        mesh.material = shaderMaterial;
        const shaderFullDraw = () => {
            engine._keepInheritedState(drawWrapper);
            light._renderId = scene.getRenderId();
            mesh._keepRecordedDraw(drawWrapper, subMesh, shaderMaterial, mesh, true);
        };
        const shaderUnchanged = () => mesh._isRecordedDrawUnchanged(drawWrapper, subMesh, shaderMaterial, mesh, true);
        // the frame's full draw of the material, whose values the draw's equal
        shaderFullDraw();
        expect(shaderUnchanged()).toBe(true);

        // a callback of another draw of the frame sets the value again: the draw's values are compared with a full draw that bound the
        // old one, so it binds the material again
        shaderMaterial.setFloat("value", 2);
        expect(shaderUnchanged()).toBe(false);
        shaderFullDraw();
        expect(shaderUnchanged()).toBe(true);
        shaderMaterial.setDefine("VALUE", true);
        expect(shaderUnchanged()).toBe(false);
    });

    it("needs a full draw after a draw of its material that is not recorded, whose observer can change the material", () => {
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        // the full draws stop at once: their effects are not built here
        vi.spyOn(material, "isReadyForSubMesh").mockReturnValue(false);
        expect(unchanged()).toBe(true);
        // another mesh of the material, whose render observer changes a value of the material without dirtying it: it is not recorded
        const observed = mesh.clone("observed")!;
        observed.onBeforeRenderObservable.add(() => material.diffuseColor.set(1, 0, 0));
        observed.render(observed.subMeshes[0], false);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("sees the step mode of a vertex buffer, which instanceDivisor changes in its hash code and the pipeline's vertex layout only", () => {
        const vertexBuffer = mesh.getVertexBuffer(VertexBuffer.NormalKind)!;
        fullDraw();
        expect(unchanged()).toBe(true);
        // the same wrapper, buffer, offset and stride
        vertexBuffer.instanceDivisor = 1;
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        vertexBuffer.instanceDivisor = 0;
        expect(unchanged()).toBe(false);
    });

    it("sees an update that creates again the GPU buffer of a vertex buffer aligned to 4 bytes, not a content update of a GPU buffer kept", () => {
        // as WebGPU does: a vertex buffer whose stride or offset is not a multiple of 4 bytes binds an aligned copy of its data
        engine._features.forceVertexBufferStrideAndOffsetMultiple4Bytes = true;
        const vertices = mesh.getTotalVertices();
        const colors = new VertexBuffer(engine, new Uint8Array(3 * vertices), "colors3", {
            updatable: true,
            stride: 3,
            size: 3,
            type: VertexBuffer.UNSIGNED_BYTE,
            normalized: true,
            useBytes: true,
        });
        const weights = new VertexBuffer(engine, new Float32Array(vertices), "weights", { updatable: true, size: 1 });
        mesh.setVerticesBuffer(colors);
        mesh.setVerticesBuffer(weights);
        fullDraw();
        expect(unchanged()).toBe(true);

        // a three-byte stride: the update creates the aligned copy again, a new GPU buffer the recorded commands do not bind
        const aligned = colors.effectiveBuffer;
        colors.update(new Uint8Array(3 * vertices));
        expect(colors.effectiveBuffer).not.toBe(aligned);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);

        // a stride of 4 bytes: the update writes the same GPU buffer, which the recorded commands bind
        const kept = weights.effectiveBuffer;
        weights.update(new Float32Array(vertices));
        expect(weights.effectiveBuffer).toBe(kept);
        expect(unchanged()).toBe(true);
    });

    it("sees the instance count the draw uses, which overridenInstanceCount sets for a mesh with instanced buffers on its geometry", () => {
        mesh.overridenInstanceCount = 8;
        fullDraw();
        expect(unchanged()).toBe(true);
        mesh.overridenInstanceCount = 3;
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("sees replaced geometry and a changed index range", () => {
        mesh.setVerticesData(
            VertexBuffer.PositionKind,
            mesh.getVerticesData(VertexBuffer.PositionKind)!.map((v) => v * 2),
            false
        );
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        subMesh.indexCount -= 3;
        expect(unchanged()).toBe(false);
    });

    it("sees a mesh switched to unindexed, which only dirties the defines of its sub meshes, which a shader material does not have", () => {
        const shaderMaterial = new ShaderMaterial("shader", scene, "default", { shaderLanguage: ShaderLanguage.WGSL });
        mesh.material = shaderMaterial;
        const shaderFullDraw = () => {
            engine._keepInheritedState(drawWrapper);
            light._renderId = scene.getRenderId();
            mesh._keepRecordedDraw(drawWrapper, subMesh, shaderMaterial, mesh, true);
        };
        const shaderUnchanged = () => mesh._isRecordedDrawUnchanged(drawWrapper, subMesh, shaderMaterial, mesh, true);
        shaderFullDraw();
        expect(shaderUnchanged()).toBe(true);
        // the same index buffer stays on the geometry: the draw it records is not indexed
        mesh.isUnIndexed = true;
        expect(subMesh.materialDefines).toBeFalsy();
        expect(shaderUnchanged()).toBe(false);
        shaderFullDraw();
        expect(shaderUnchanged()).toBe(true);
        mesh.isUnIndexed = false;
        expect(shaderUnchanged()).toBe(false);
    });

    it("sees a changed vertex range, which unindexed and point draws use", () => {
        subMesh.verticesCount -= 1;
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        subMesh.verticesStart += 1;
        expect(unchanged()).toBe(false);
    });

    it("sees the pipeline state its material sets from plain fields, which do not mark it dirty", () => {
        const changes = [
            () => (material.disableDepthWrite = true),
            () => (material.disableColorWrite = true),
            () => (material.forceDepthWrite = true),
            () => (material.depthFunction = Constants.LEQUAL),
            () => (material.zOffset = 1),
            () => (material.zOffsetUnits = 1),
        ];
        for (const change of changes) {
            change();
            expect(unchanged()).toBe(false);
            fullDraw();
            expect(unchanged()).toBe(true);
        }
    });

    it("sees the engine's color writes, which the depth prepass turns off for the same draw wrapper", () => {
        engine.setColorWrite(false);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        engine.setColorWrite(true);
        expect(unchanged()).toBe(false);
    });

    it("sees the states it inherits from the engine without setting them: depth, the stencil of both faces and the blend", () => {
        const changes: Array<[() => void, () => void]> = [
            [() => engine.setDepthWrite(false), () => engine.setDepthWrite(true)],
            [() => engine.setDepthBuffer(false), () => engine.setDepthBuffer(true)],
            [() => engine.setDepthFunction(Constants.ALWAYS), () => engine.setDepthFunction(Constants.LEQUAL)],
            [() => engine.setStencilBuffer(true), () => engine.setStencilBuffer(false)],
            [() => engine.setStencilFunction(Constants.EQUAL), () => engine.setStencilFunction(Constants.ALWAYS)],
            [() => engine.setStencilFunctionReference(2), () => engine.setStencilFunctionReference(1)],
            [() => engine.setStencilMask(0x0f), () => engine.setStencilMask(0xff)],
            [() => engine.setStencilBackFunction(Constants.EQUAL), () => engine.setStencilBackFunction(Constants.ALWAYS)],
            [() => engine.setStencilBackOperationPass(Constants.REPLACE), () => engine.setStencilBackOperationPass(Constants.KEEP)],
            [() => engine.setAlphaMode(Constants.ALPHA_ADD, true), () => engine.setAlphaMode(Constants.ALPHA_DISABLE, true)],
        ];
        for (const [change, restore] of changes) {
            restore();
            fullDraw();
            expect(unchanged()).toBe(true);
            change();
            expect(unchanged()).toBe(false);
            restore();
        }
    });

    it("sees the blend equations it inherits, which the alpha mode does not tell (ALPHA_ONEONE_ONEONE under MAX and ADD)", () => {
        engine.setAlphaMode(Constants.ALPHA_ONEONE_ONEONE, true);
        engine.setAlphaEquation(Constants.ALPHA_EQUATION_MAX);
        fullDraw();
        expect(unchanged()).toBe(true);
        engine.setAlphaEquation(Constants.ALPHA_EQUATION_ADD);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        // an alpha mode that changes resets the equations of the alpha state (AlphaState.setAlphaMode) without the engine's last
        // setAlphaEquation: the pipeline reads the alpha state
        engine.setAlphaEquation(Constants.ALPHA_EQUATION_MAX);
        fullDraw();
        engine._alphaState.setAlphaMode(Constants.ALPHA_ONEONE_ONEONE, 0);
        expect(engine.getAlphaEquation()).toBe(Constants.ALPHA_EQUATION_MAX);
        expect(unchanged()).toBe(false);
    });

    it("sees the blend it inherits for each target, not only the first one (multiple render targets)", () => {
        engine._alphaState.setAlphaBlend(true, 1);
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        engine._alphaState.setAlphaMode(Constants.ALPHA_ADD, 1);
        expect(unchanged()).toBe(false);
    });

    it("sees the effective side orientation, from the material or from the mesh, which do not mark the material dirty", () => {
        const opposite = (orientation: number) =>
            orientation === Constants.MATERIAL_CounterClockWiseSideOrientation ? Constants.MATERIAL_ClockWiseSideOrientation : Constants.MATERIAL_CounterClockWiseSideOrientation;
        material.sideOrientation = opposite(material._getEffectiveOrientation(mesh));
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        material.sideOrientation = null;
        fullDraw();
        expect(unchanged()).toBe(true);
        mesh.sideOrientation = opposite(mesh.sideOrientation);
        expect(unchanged()).toBe(false);
    });

    it("sees the culling the geometry rendering of its pass reverses, which the task's setter only changes in the pass's configuration", () => {
        // the task's depth peeling renderer builds texture layouts, which a NullEngine does not
        vi.spyOn(engine, "buildTextureLayout").mockImplementation((textureStatus) => textureStatus.map((enabled, index) => (enabled ? index + 1 : 0)));
        const task = new FrameGraphGeometryRendererTask("geometry", new FrameGraph(scene), scene);
        const renderPassId = task.objectRenderer.renderPassId;
        // the configuration of the pass, as the task records it (FrameGraphGeometryRendererTask.record)
        MaterialHelperGeometryRendering.CreateConfiguration(renderPassId);
        const mainPassId = engine.currentRenderPassId;
        engine.currentRenderPassId = renderPassId;
        try {
            fullDraw();
            expect(unchanged()).toBe(true);
            task.reverseCulling = true;
            expect(unchanged()).toBe(false);
            fullDraw();
            expect(unchanged()).toBe(true);
            task.reverseCulling = false;
            expect(unchanged()).toBe(false);
        } finally {
            engine.currentRenderPassId = mainPassId;
            MaterialHelperGeometryRendering.DeleteConfiguration(renderPassId);
        }
    });

    it("sees the per-mesh values the geometry rendering of its pass writes, which their setters and providers do not invalidate", () => {
        // a pass with object ID and mesh-blending tag textures, as the task records them (FrameGraphGeometryRendererTask.record)
        const renderPassId = engine.createRenderPassId("geometry");
        const configuration = MaterialHelperGeometryRendering.CreateConfiguration(renderPassId);
        configuration.defines["PREPASS_MESH_BLEND_TAG_INDEX"] = 0;
        configuration.defines["PREPASS_OBJECT_ID_INDEX"] = 1;
        let objectId = 1;
        configuration.objectIdProvider = () => objectId;
        const mainPassId = engine.currentRenderPassId;
        engine.currentRenderPassId = renderPassId;
        // two meshes of one material with the same values: the first one's full draw is the frame's reference for the other one
        const other = mesh.clone("other")!;
        const otherSubMesh = other.subMeshes[0];
        const otherDrawWrapper = new DrawWrapper(engine);
        otherDrawWrapper.effect = drawWrapper.effect;
        const draw = (target: Mesh, targetSubMesh: SubMesh, wrapper: DrawWrapper) => {
            engine._keepInheritedState(wrapper);
            light._renderId = scene.getRenderId();
            target._keepRecordedDraw(wrapper, targetSubMesh, material, target, true);
        };
        const otherUnchanged = () => other._isRecordedDrawUnchanged(otherDrawWrapper, otherSubMesh, material, other, true);
        try {
            draw(mesh, subMesh, drawWrapper);
            draw(other, otherSubMesh, otherDrawWrapper);
            nextFrame();
            draw(mesh, subMesh, drawWrapper);
            expect(otherUnchanged()).toBe(true);
            other.meshBlendingTag = 1;
            expect(otherUnchanged()).toBe(false);
            draw(other, otherSubMesh, otherDrawWrapper);
            expect(otherUnchanged()).toBe(true);
            objectId = 2;
            expect(otherUnchanged()).toBe(false);
        } finally {
            engine.currentRenderPassId = mainPassId;
            MaterialHelperGeometryRendering.DeleteConfiguration(renderPassId);
        }
    });

    it("sees the effective fill mode, which a mesh's overrideRenderingFillMode sets without invalidating anything (a wireframe draws lines)", () => {
        mesh.overrideRenderingFillMode = Constants.MATERIAL_WireFrameFillMode;
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        mesh.overrideRenderingFillMode = null;
        expect(unchanged()).toBe(false);
    });

    it("sees the culled faces the engine forces over the material's (cullBackFaces), which the culling of a full draw follows", () => {
        engine.cullBackFaces = false;
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        engine.cullBackFaces = null;
        expect(unchanged()).toBe(false);
    });

    it("needs its lights bound in the frame", () => {
        scene.incrementRenderId();
        expect(unchanged()).toBe(false);
        light._renderId = scene.getRenderId();
        expect(unchanged()).toBe(true);
    });

    it("is not kept when the engine cannot compare its per-draw values", () => {
        vi.spyOn(engine, "_canKeepRecordedDraw").mockReturnValue(false);
        fullDraw();
        expect(unchanged()).toBe(false);
    });

    it("is not kept in floating origin mode, where a bind writes the world matrix minus the eye", () => {
        createScene({ useFloatingOrigin: true });
        fullDraw();
        expect(unchanged()).toBe(false);
        scene.dispose();
    });

    describe("with the shared uniform buffers tracked in the frame, as in WebGPU", () => {
        // another draw of the material, the frame's reference when it is kept
        let other: DrawWrapper;
        const effect = { bindUniformBuffer: vi.fn() } as unknown as Effect;

        // a pass of the frame: its first full draw binds the light (written again for each pass, in a new buffer if its values changed
        // since a draw bound it in the frame)
        const pass = () => {
            scene.incrementRenderId();
            light._bindLight(0, scene, effect, false);
        };
        const keep = (wrapper: DrawWrapper) => {
            engine._keepInheritedState(wrapper);
            mesh._keepRecordedDraw(wrapper, subMesh, material, mesh, true);
        };

        beforeEach(() => {
            vi.spyOn(engine, "supportsUniformBuffers", "get").mockReturnValue(true);
            engine._features.trackUbosInFrame = true;
            createScene();
            other = new DrawWrapper(engine);
            other.effect = drawWrapper.effect;
            // a frame of two passes with the same light: the draw of the second one is kept with the light's first buffer
            engine.endFrame();
            pass();
            keep(other);
            pass();
            keep(drawWrapper);
            // the next frame: the first pass keeps the frame's reference, and the draw is checked in the second pass
            engine.endFrame();
            pass();
            keep(other);
        });

        it("is encoded again in a later pass of the frame while its light stays on its first buffer", () => {
            pass();
            expect(light._uniformBuffer._isFirstBufferBound()).toBe(true);
            expect(unchanged()).toBe(true);
        });

        it("is not encoded again in a later pass of the frame that wrote its light again, whose full draws bind the new buffer", () => {
            light.intensity = 0.5;
            pass();
            expect(light._uniformBuffer._isFirstBufferBound()).toBe(false);
            expect(unchanged()).toBe(false);
            // a full draw there is not kept, and is not the frame's reference for the draws after it
            keep(other);
            expect(other._recordedMaterial).toBeNull();
            expect(material._getRecordedDrawReference(drawWrapper.effect!)).toBeNull();
        });

        it("is not encoded again after its light's intensity changes in the pass, which a full draw writes again when it binds the light", () => {
            pass();
            // the same intensity again keeps the draw
            light.intensity = 1;
            expect(unchanged()).toBe(true);
            // a rendering group callback between two draws of the pass, which does not invalidate the light's data
            light.intensity = 0.5;
            expect(light._uniformBuffer._isFirstBufferBound()).toBe(true);
            expect(unchanged()).toBe(false);
            // and back before the draw: the light's data holds that intensity
            light.intensity = 1;
            expect(unchanged()).toBe(true);
        });

        it("rejects a shared material buffer changed within the frame", () => {
            material._uniformBuffer.addUniform("sharedValue", 4);
            material._uniformBuffer.updateFloat4("sharedValue", 1, 2, 3, 4);
            material._uniformBuffer.update();
            keep(drawWrapper);
            expect(unchanged()).toBe(true);
            material._uniformBuffer.updateFloat4("sharedValue", 2, 2, 3, 4);
            material._uniformBuffer.update();
            expect(unchanged()).toBe(false);
            keep(other);
            expect(other._recordedMaterial).toBeNull();
        });

        it("rejects a replaced shared material buffer even when it is the first version", () => {
            keep(drawWrapper);
            material._uniformBuffer = new UniformBuffer(engine);
            material._uniformBuffer.addUniform("sharedValue", 4);
            material._uniformBuffer.create();
            expect(material._uniformBuffer._isFirstBufferBound()).toBe(true);
            expect(unchanged()).toBe(false);
        });

        it("is not encoded again for a camera whose view moved off the first buffer when the order of two cameras of a pass changes", () => {
            // a camera of the pass: its view is written to the scene's uniform buffer, in a new buffer if another camera used it
            const cameraA = Matrix.Translation(1, 0, 0);
            const cameraB = Matrix.Translation(-1, 0, 0);
            const view = (matrix: Matrix) => {
                scene.setTransformMatrix(matrix, Matrix.Identity());
                scene.finalizeSceneUbo();
            };
            const frame = (first: Matrix) => {
                engine.endFrame();
                pass();
                view(first);
            };
            // cameras A then B: A's draw is recorded with A's view on the first buffer
            frame(cameraA);
            keep(drawWrapper);
            expect(drawWrapper._recordedMaterial).toBe(material);
            view(cameraB);
            expect(scene.getSceneUniformBuffer()._isFirstBufferBound()).toBe(false);
            // the same order again: A's view is on the first buffer, and its draw is encoded again
            frame(cameraA);
            keep(other);
            expect(unchanged()).toBe(true);
            // B then A: B's view takes the first buffer, which A's recorded commands bind, and A's draw is not encoded again
            frame(cameraB);
            keep(other);
            view(cameraA);
            expect(scene.getSceneUniformBuffer()._isFirstBufferBound()).toBe(false);
            expect(unchanged()).toBe(false);
        });

        it("is not encoded again in a later pass of the frame that wrote the scene's uniform buffer again", () => {
            pass();
            // the scene's uniform buffer, used in the frame, gets another view
            scene.finalizeSceneUbo();
            scene.setTransformMatrix(Matrix.Translation(1, 0, 0), Matrix.Identity());
            expect(scene.getSceneUniformBuffer()._isFirstBufferBound()).toBe(false);
            expect(unchanged()).toBe(false);
        });
    });

    describe("with a cascaded shadow generator", () => {
        let sun: DirectionalLight;
        let generator: CascadedShadowGenerator;

        // the shadow map computes the cascades when it binds, for the camera rendering at that moment
        const computeCascades = () => generator.getShadowMap()!.onBeforeBindObservable.notifyObservers(generator.getShadowMap()!);

        // a full draw of a WGSL receiver compiled with the sun's cascades buffer: the generator binds the buffer of its camera
        const receiverDraw = () => {
            const index = mesh.lightSources.indexOf(sun);
            const effect = { shaderLanguage: ShaderLanguage.WGSL, _uniformBuffersNames: { ["cascades" + index]: 0 }, setTexture: vi.fn(), bindUniformBuffer: vi.fn() };
            generator.bindShadowLight(index.toString(), effect as unknown as Effect);
            sun._renderId = scene.getRenderId();
            fullDraw();
        };

        // a later frame, where another draw of the material binds (the reference of the frame) and the lights are bound
        const laterFrame = () => {
            nextFrame();
            light._renderId = sun._renderId = scene.getRenderId();
            const reference = new DrawWrapper(engine);
            reference.effect = drawWrapper.effect;
            material._keepRecordedDrawReference(drawWrapper.effect!, reference);
        };

        beforeEach(() => {
            engine._features.supportCSM = true;
            // NullEngine cannot allocate the depth texture of the shadow map, and WGSL receivers only exist with uniform buffers
            vi.spyOn(engine, "_createDepthStencilTexture").mockImplementation(() => new InternalTexture(engine, InternalTextureSource.DepthStencil));
            vi.spyOn(engine, "supportsUniformBuffers", "get").mockReturnValue(true);
            sun = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
            generator = new CascadedShadowGenerator(1024, sun);
            receiverDraw();
        });

        it("binds again when its receivers get the cascades buffer of another camera", () => {
            laterFrame();
            expect(unchanged()).toBe(true);
            scene.activeCamera = new FreeCamera("second", new Vector3(20, 5, -10), scene);
            laterFrame();
            computeCascades();
            expect(unchanged()).toBe(false);
            receiverDraw();
            expect(unchanged()).toBe(true);
        });

        it("shares the frame's reference between the cascades of its shadow map, each cascade drawing with its own matrix, while its bias stays", () => {
            vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
            // two cascades with different matrices (their frustum split is not what this checks): the generator writes each one in the
            // scene uniform buffer of its cascade when the cascade renders
            vi.spyOn(generator, "getCascadeViewMatrix").mockImplementation((layer) => Matrix.Translation(layer + 1, 2 * layer, 0));
            vi.spyOn(generator, "getCascadeProjectionMatrix").mockImplementation(() => Matrix.Identity());
            vi.spyOn(generator, "getCascadeTransformMatrix").mockImplementation((layer) => Matrix.Translation(layer + 1, 2 * layer, 0));
            // the full draws go through with an effect that takes any value and buffer: the depth effect is not built here
            vi.spyOn(generator, "isReady").mockReturnValue(true);
            const members: Record<string, unknown> = { getEngine: () => engine };
            const effect = new Proxy(members, {
                get: (target, key) => (typeof key === "string" && /^(set|bind)/.test(key) ? (target[key] ??= vi.fn()) : target[key as string]),
            }) as unknown as Effect;
            // two casters of the same material and effect, with a draw wrapper for each cascade: each cascade has its own pass
            const shadowMap = generator.getShadowMap()!;
            const passes = shadowMap.renderPassIds;
            const casters = [subMesh, mesh.clone("second")!.subMeshes[0]];
            for (const caster of casters) {
                for (const pass of passes) {
                    caster._getDrawWrapper(pass, true)!.effect = effect;
                }
            }
            // a draw encoded again binds the scene uniform buffer its cascade bound when it was recorded: the view of the cascade, whose
            // matrix the generator wrote there
            const replays: string[] = [];
            vi.spyOn(engine, "_replayRecordedDraw").mockImplementation((wrapper) => {
                const layer = passes.indexOf(engine.currentRenderPassId);
                const caster = casters.findIndex((candidate) => candidate._getDrawWrapper(passes[layer]) === wrapper);
                const view = scene.getSceneUniformBuffer() as any;
                const ownView = view === (generator as any)._sceneUBOs[layer];
                const offset = view._uniformLocations["viewProjection"];
                const written = Matrix.FromArray(Array.from(view._bufferData.subarray(offset, offset + 16)));
                const ownMatrix = written.equals(generator.getCascadeTransformMatrix(layer)!);
                replays.push(`caster ${caster} in cascade ${layer}${ownView && ownMatrix ? "" : " with another view"}`);
                return true;
            });
            // a cascade as the shadow map renders it: its pass, the generator's setup of the cascade (its scene uniform buffer, written
            // with its matrices), then the casters
            const frame = () => {
                nextFrame();
                computeCascades();
                for (const layer of [0, 1]) {
                    // as the render target renders each layer: a fresh render id, so that the pass draws each sub mesh once
                    scene.incrementRenderId();
                    engine.currentRenderPassId = passes[layer];
                    shadowMap.onBeforeRenderObservable.notifyObservers(layer);
                    for (const caster of casters) {
                        (generator as any)._renderSubMeshForShadowMap(caster, false);
                    }
                }
            };
            frame();
            expect(replays).toEqual([]);
            expect(generator.getCascadeTransformMatrix(0)!.equalsWithEpsilon(generator.getCascadeTransformMatrix(1)!)).toBe(false);

            // the first caster's draw in the first cascade is the frame's reference of the generator, for both cascades
            frame();
            expect(replays).toEqual(["caster 1 in cascade 0", "caster 0 in cascade 1", "caster 1 in cascade 1"]);

            // the bias changed for the second cascade only (by an observer of the shadow map), which the generator writes in each draw:
            // that cascade needs a full draw of its own
            shadowMap.onBeforeRenderObservable.add((layer) => (generator.bias = layer === 1 ? 0.001 : 0.00005));
            replays.length = 0;
            frame();
            expect(replays).toEqual(["caster 1 in cascade 0", "caster 1 in cascade 1"]);
        });
    });

    describe("with thin instances", () => {
        const matrices = (count: number) => {
            const data = new Float32Array(16 * count);
            for (let i = 0; i < count; i++) {
                Matrix.Translation(i * 2, 0, 0).copyToArray(data, i * 16);
            }
            return data;
        };

        beforeEach(() => {
            mesh.thinInstanceSetBuffer("matrix", matrices(10), 16, false);
            fullDraw();
        });

        it("follows matrices changed in the same buffer", () => {
            mesh._thinInstanceDataStorage.matrixData![13] = 5;
            mesh.thinInstanceBufferUpdated("matrix");
            expect(unchanged()).toBe(true);
        });

        it("sees a changed instance count", () => {
            mesh.thinInstanceCount = 5;
            expect(unchanged()).toBe(false);
        });

        it("sees a new instance buffer", () => {
            mesh.thinInstanceSetBuffer("matrix", matrices(20), 16, false);
            expect(unchanged()).toBe(false);
            fullDraw();
            expect(unchanged()).toBe(true);
        });

        it("is not recorded when its previous matrices are written from the current ones after each draw", () => {
            expect(mesh._canRecordThinInstances()).toBe(true);
            scene.needsPreviousWorldMatrices = true;
            expect(mesh._canRecordThinInstances()).toBe(false);
            mesh.thinInstanceSetBuffer("previousMatrix", matrices(10), 16, false);
            expect(mesh._canRecordThinInstances()).toBe(true);
        });
    });

    describe("what a draw needs around it to be encoded again without rendering the mesh", () => {
        function recorded() {
            return (mesh as any)._canRecordDraw(subMesh, mesh._getInstancesRenderList(subMesh._id)) ? (mesh as any)._getUnchangedRecordedDraw(subMesh) : null;
        }

        beforeEach(() => {
            vi.spyOn(material, "_canReplayRecordedDraw").mockReturnValue(true);
            vi.spyOn(mesh, "_isRecordedDrawUnchanged").mockReturnValue(true);
        });

        it("encodes again an unchanged draw nothing runs around", () => {
            expect(recorded()).toBe(subMesh._drawWrapper);
        });

        it("renders a mesh with an outline or an overlay, which the outline renderer draws around its full draw", () => {
            mesh.renderOutline = true;
            expect(recorded()).toBeNull();
            mesh.renderOutline = false;
            mesh.renderOverlay = true;
            expect(recorded()).toBeNull();
        });

        it("encodes the draw between the scene's steps before and after rendering a mesh, as a full draw", () => {
            vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
            vi.spyOn(engine, "_canEncodeRecordedDraw").mockReturnValue(true);
            const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
            const component = { name: "steps" } as any;
            const before = vi.fn();
            const after = vi.fn();
            scene._beforeRenderingMeshStage.registerStep(0, component, before);
            scene._afterRenderingMeshStage.registerStep(0, component, after);

            mesh.render(subMesh, false);
            expect(replay).toHaveBeenCalledTimes(1);
            expect(before).toHaveBeenCalledTimes(1);
            expect(after).toHaveBeenCalledTimes(1);
            expect(before.mock.invocationCallOrder[0]).toBeLessThan(replay.mock.invocationCallOrder[0]);
            expect(after.mock.invocationCallOrder[0]).toBeGreaterThan(replay.mock.invocationCallOrder[0]);
        });

        it("marks the buffer of the mesh's uniform buffer as used in the frame when it encodes the draw, as a full draw's update does", () => {
            vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
            vi.spyOn(engine, "_canEncodeRecordedDraw").mockReturnValue(true);
            const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
            const mark = vi.spyOn(mesh._uniformBuffer, "_markBufferUsed");
            const markMaterial = vi.spyOn(material._uniformBuffer, "_markBufferUsed");
            mesh.render(subMesh, false);
            expect(replay).toHaveBeenCalledTimes(1);
            expect(mark).toHaveBeenCalledTimes(1);
            expect(mark.mock.invocationCallOrder[0]).toBeGreaterThan(replay.mock.invocationCallOrder[0]);
            expect(markMaterial).toHaveBeenCalledTimes(1);
            expect(markMaterial.mock.invocationCallOrder[0]).toBeGreaterThan(replay.mock.invocationCallOrder[0]);
        });

        it("renders a mesh with draw observers", () => {
            mesh.onBeforeDrawObservable.add(() => {});
            expect(recorded()).toBeNull();
        });

        it("reads an undefined occlusionType (without the occlusion queries module) as no occlusion query", () => {
            Object.defineProperty(mesh, "occlusionType", { value: undefined, configurable: true, writable: true });
            expect(recorded()).toBe(subMesh._drawWrapper);
            mesh.occlusionType = AbstractMesh.OCCLUSION_TYPE_OPTIMISTIC;
            expect(recorded()).toBeNull();
        });
    });

    it("is not encoded again in a shadow map for a mesh with draw observers, which a full draw notifies there too", () => {
        const generator = new ShadowGenerator(256, new DirectionalLight("sun", new Vector3(0, -1, 0), scene));
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        vi.spyOn(subMesh, "_getDrawWrapper").mockReturnValue(drawWrapper);
        vi.spyOn(mesh, "_isRecordedDrawUnchanged").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        // the full path stops at once: its depth effect is not built here
        vi.spyOn(generator, "isReady").mockReturnValue(false);

        const mark = vi.spyOn(mesh._uniformBuffer, "_markBufferUsed");

        // a new frame for each draw: a sub mesh is drawn once per frame in a shadow map
        scene.incrementRenderId();
        (generator as any)._renderSubMeshForShadowMap(subMesh, false);
        expect(replay).toHaveBeenCalledTimes(1);
        // the draw encoded again marks the buffer of the mesh's uniform buffer as used in the frame, as a full draw's update does
        expect(mark).toHaveBeenCalledTimes(1);
        mesh.onBeforeDrawObservable.add(() => {});
        scene.incrementRenderId();
        (generator as any)._renderSubMeshForShadowMap(subMesh, false);
        expect(replay).toHaveBeenCalledTimes(1);
    });

    it("is not encoded again in a shadow map for an instance drawn as a regular mesh (mirrored), whose full draw binds its source's buffer", () => {
        const generator = new ShadowGenerator(256, new DirectionalLight("sun", new Vector3(0, -1, 0), scene));
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        const instance = mesh.createInstance("mirrored");
        instance.scaling.x = -1;
        // as InstancedMesh._activate sets it for an instance whose determinant has another sign than its source's
        instance._internalAbstractMeshDataInfo._actAsRegularMesh = true;
        const instanceSubMesh = instance.subMeshes[0];
        expect(instanceSubMesh.getEffectiveMesh()).toBe(instance);
        expect(instanceSubMesh.getRenderingMesh()).toBe(mesh);
        for (const caster of [subMesh, instanceSubMesh]) {
            vi.spyOn(caster, "_getDrawWrapper").mockReturnValue(drawWrapper);
        }
        vi.spyOn(mesh, "_isRecordedDrawUnchanged").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        // the full path stops at once: its depth effect is not built here
        vi.spyOn(generator, "isReady").mockReturnValue(false);

        scene.incrementRenderId();
        (generator as any)._renderSubMeshForShadowMap(subMesh, false);
        expect(replay).toHaveBeenCalledTimes(1);
        scene.incrementRenderId();
        (generator as any)._renderSubMeshForShadowMap(instanceSubMesh, false);
        expect(replay).toHaveBeenCalledTimes(1);
    });

    it("is not encoded again in a shadow map for a caster the batch does not render itself, which a full draw skips", () => {
        const generator = new ShadowGenerator(256, new DirectionalLight("sun", new Vector3(0, -1, 0), scene));
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        vi.spyOn(subMesh, "_getDrawWrapper").mockReturnValue(drawWrapper);
        vi.spyOn(mesh, "_isRecordedDrawUnchanged").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        // the full path stops at once: its depth effect is not built here
        vi.spyOn(generator, "isReady").mockReturnValue(false);

        // a caster that is not visible: the batch does not render it itself, and its full draw in the shadow map draws nothing
        mesh.isVisible = false;
        scene.incrementRenderId();
        (generator as any)._renderSubMeshForShadowMap(subMesh, false);
        expect(replay).not.toHaveBeenCalled();
        mesh.isVisible = true;
        scene.incrementRenderId();
        (generator as any)._renderSubMeshForShadowMap(subMesh, false);
        expect(replay).toHaveBeenCalledTimes(1);
    });

    it("never encodes again without binding a material that forces the depth writes, which a full draw leaves on", () => {
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        material.forceDepthWrite = true;
        expect(material._canReplayRecordedDraw()).toBe(false);
    });

    it("never encodes again without binding a WGSL shader material with custom buffers or textures, whose setters only change dictionaries", () => {
        const shaderMaterial = new ShaderMaterial("shader", scene, "default", { shaderLanguage: ShaderLanguage.WGSL });
        // what a WebGPU engine sets when it creates the material's uniform buffer
        (shaderMaterial as any)._shaderLanguage = ShaderLanguage.WGSL;
        expect(shaderMaterial._canReplayRecordedDraw()).toBe(true);
        shaderMaterial.setUniformBuffer("custom", new UniformBuffer(engine));
        expect(shaderMaterial._canReplayRecordedDraw()).toBe(false);
        const withStorage = new ShaderMaterial("storage", scene, "default", { shaderLanguage: ShaderLanguage.WGSL });
        (withStorage as any)._shaderLanguage = ShaderLanguage.WGSL;
        withStorage.setStorageBuffer("custom", {} as any);
        expect(withStorage._canReplayRecordedDraw()).toBe(false);
    });

    it("compares a shadow map draw only to the frame's reference of its own shadow generator", () => {
        // two generators with the same caster material and effect: only the second one's bias changed
        const first = {};
        const second = {};
        const other = new DrawWrapper(engine);
        other.effect = drawWrapper.effect;
        engine._keepInheritedState(other);
        mesh._keepRecordedDraw(other, subMesh, material, mesh, false, second);
        nextFrame();
        engine._keepInheritedState(drawWrapper);
        mesh._keepRecordedDraw(drawWrapper, subMesh, material, mesh, false, first);
        // the first generator's full draw is the frame's reference: the second one's draw is bound again
        expect(mesh._isRecordedDrawUnchanged(other, subMesh, material, mesh, false, second)).toBe(false);
        expect(mesh._isRecordedDrawUnchanged(drawWrapper, subMesh, material, mesh, false, first)).toBe(true);
    });

    it("never encodes again without binding a material with unbind observers", () => {
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        expect(material._canReplayRecordedDraw()).toBe(true);
        material.onUnBindObservable.add(() => {});
        expect(material._canReplayRecordedDraw()).toBe(false);
    });

    it("never encodes again without binding a material with an active plugin that binds values of the mesh, as a user plugin may, but does with the built-in PBR plugins", () => {
        // a user plugin that binds a value of the mesh of the sub mesh (its metadata)
        class MetadataPlugin extends MaterialPluginBase {
            public constructor(material: Material) {
                super(material, "Metadata", 200, {}, true, true);
            }
            public override bindForSubMesh(uniformBuffer: UniformBuffer, _scene: Scene, _engine: AbstractEngine, sub: SubMesh): void {
                uniformBuffer.updateFloat("metadataValue", sub.getMesh().metadata?.value ?? 0);
            }
            public override getClassName(): string {
                return "MetadataPlugin";
            }
            public override isCompatible(): boolean {
                return true;
            }
        }
        const pbr = new PBRMaterial("pbr", scene);
        (pbr as any)._shaderLanguage = ShaderLanguage.WGSL;
        pbr.clearCoat.isEnabled = true;
        pbr.sheen.isEnabled = true;
        pbr.iridescence.isEnabled = true;
        pbr.anisotropy.isEnabled = true;
        pbr.detailMap.isEnabled = true;
        expect(pbr._canReplayRecordedDraw()).toBe(true);
        new MetadataPlugin(pbr);
        expect(pbr._canReplayRecordedDraw()).toBe(false);

        // A and B share the material, with the same values until only B's metadata changes: B's draw, whose recorded values still
        // equal those of A's full draw (the plugin does not run when a draw is encoded again), is bound
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        vi.spyOn(engine, "_canEncodeRecordedDraw").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        // the full draws stop at once: their effects are not built here
        vi.spyOn(pbr, "isReadyForSubMesh").mockReturnValue(false);
        const a = mesh;
        const b = mesh.clone("B")!;
        a.metadata = { value: 1 };
        b.metadata = { value: 1 };
        for (const drawn of [a, b]) {
            drawn.material = pbr;
            vi.spyOn(drawn, "_isRecordedDrawUnchanged").mockReturnValue(true);
        }
        b.metadata.value = 2;
        a.render(a.subMeshes[0], false);
        b.render(b.subMeshes[0], false);
        expect(replay).not.toHaveBeenCalled();
    });

    it("checks nothing in Mesh.render unless a snapshot records with the recorded draws switched on", () => {
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        const check = vi.spyOn(mesh as any, "_getUnchangedRecordedDraw");
        // snapshot rendering with the recorded draws off: a recording costs what it did before them
        vi.spyOn(engine, "snapshotRendering", "get").mockReturnValue(true);
        mesh.render(subMesh, false);
        expect(check).not.toHaveBeenCalled();
        // with them on, the draw is checked first
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        mesh.render(subMesh, false);
        expect(check).toHaveBeenCalledTimes(1);
    });

    it("never encodes again without binding a material the depth prepass draws with another effect through the same draw wrapper", () => {
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        material.needDepthPrePass = true;
        expect(material._canReplayRecordedDraw()).toBe(false);
    });

    it("neither checks nor keeps in Mesh.render a draw whose material cannot be encoded again, and drops what was recorded for it", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        const check = vi.spyOn(mesh as any, "_getUnchangedRecordedDraw");
        const keep = vi.spyOn(mesh, "_keepRecordedDraw");
        const keepState = vi.spyOn(engine, "_keepInheritedState");
        subMesh._drawWrapper._recordedMaterial = material;
        // a GLSL material is never encoded again
        mesh.render(subMesh, false);
        expect(check).not.toHaveBeenCalled();
        expect(keep).not.toHaveBeenCalled();
        expect(keepState).not.toHaveBeenCalled();
        expect(subMesh._drawWrapper._recordedMaterial).toBeNull();
    });

    it("neither checks nor keeps in Mesh.render a draw that writes velocity, whose bind keeps the previous world matrix of its mesh", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        const check = vi.spyOn(mesh as any, "_getUnchangedRecordedDraw");
        const keep = vi.spyOn(mesh, "_keepRecordedDraw");
        for (const velocity of ["PREPASS_VELOCITY", "PREPASS_VELOCITY_LINEAR"]) {
            const defines = new MaterialDefines();
            defines[velocity] = true;
            subMesh.materialDefines = defines;
            subMesh._drawWrapper._recordedMaterial = material;
            mesh.render(subMesh, false);
            expect(check).not.toHaveBeenCalled();
            expect(keep).not.toHaveBeenCalled();
            expect(subMesh._drawWrapper._recordedMaterial).toBeNull();
        }
    });

    it("neither checks nor keeps in Mesh.render a draw of a mesh with render observers, and records it again once they are removed", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        const keepState = vi.spyOn(engine, "_keepInheritedState");
        const replay = vi.spyOn(engine, "_replayRecordedDraw");
        // a draw recorded before
        subMesh._drawWrapper._recordedMaterial = material;

        // an observer can set states around the full draw, which its commands would keep: the draw is neither checked nor kept (the
        // states it inherits are kept first), and what was recorded for it is dropped
        const observer = mesh.onBeforeRenderObservable.add(() => {});
        mesh.render(subMesh, false);
        expect(keepState).not.toHaveBeenCalled();
        expect(subMesh._drawWrapper._recordedMaterial).toBeNull();

        // removed: the draw is recorded again before it can be encoded again
        mesh.onBeforeRenderObservable.remove(observer);
        mesh.render(subMesh, false);
        expect(keepState).toHaveBeenCalledTimes(1);
        expect(replay).not.toHaveBeenCalled();
    });

    it("keeps the states a draw inherits where its recorded draw is checked, before its mesh sets its alpha mode", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        // the full draw goes as far as the alpha mode: its effect is not built here
        vi.spyOn(material, "isReadyForSubMesh").mockReturnValue(true);
        const keepState = vi.spyOn(engine, "_keepInheritedState");
        const setAlphaMode = vi.spyOn(engine, "setAlphaMode");
        mesh.render(subMesh, true);
        expect(keepState).toHaveBeenCalledTimes(1);
        expect(setAlphaMode).toHaveBeenCalledTimes(1);
        expect(keepState.mock.invocationCallOrder[0]).toBeLessThan(setAlphaMode.mock.invocationCallOrder[0]);
    });

    it("sets the alpha mode of its material when it encodes a draw again, as a full draw does for the draws after it", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        vi.spyOn(mesh as any, "_getUnchangedRecordedDraw").mockReturnValue(subMesh._drawWrapper);
        vi.spyOn(engine, "_canEncodeRecordedDraw").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        material.alphaMode = Constants.ALPHA_ADD;
        engine.setAlphaMode(Constants.ALPHA_DISABLE);
        mesh.render(subMesh, true);
        expect(replay).toHaveBeenCalledTimes(1);
        expect(engine.getAlphaMode()).toBe(Constants.ALPHA_ADD);
        // a mesh that does not set its alpha mode leaves the engine's
        engine.setAlphaMode(Constants.ALPHA_DISABLE);
        mesh.render(subMesh, false);
        expect(replay).toHaveBeenCalledTimes(2);
        expect(engine.getAlphaMode()).toBe(Constants.ALPHA_DISABLE);
    });

    it("sets the stencil of its material when it encodes a draw again, as its full draw does, not the one a draw in between left (A, B, C)", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        vi.spyOn(engine, "_canEncodeRecordedDraw").mockReturnValue(true);
        // A and C draw with the material, which has no stencil, and are encoded again
        const a = mesh;
        const c = mesh.clone("C")!;
        for (const drawn of [a, c]) {
            vi.spyOn(drawn as any, "_getUnchangedRecordedDraw").mockImplementation((sub: any) => sub._drawWrapper);
        }
        // the stencil the engine gives the render pass at a draw: the material's set by the last setState while it is enabled, else
        // the global one (a NullEngine keeps no state: here it keeps the material's stencil, as the other engines do)
        const composer = engine.stencilStateComposer;
        vi.spyOn(engine, "setState").mockImplementation((_culling, _zOffset, _force, _reverse, _cullBackFaces, stencil) => {
            composer.stencilMaterial = stencil;
        });
        const stencils: unknown[] = [];
        vi.spyOn(engine, "_replayRecordedDraw").mockImplementation(() => {
            stencils.push(composer.stencilMaterial);
            return true;
        });
        // the global stencil test with reference 1, and B drawn in full between A and C with a stencil of reference 2
        engine.setStencilBuffer(true);
        engine.setStencilFunctionReference(1);
        const b = new StandardMaterial("B", scene);
        b.stencil.enabled = true;
        b.stencil.funcRef = 2;

        a.render(a.subMeshes[0], false);
        // what the full draw of B sets before it binds (Material._preBind)
        engine.setState(b.backFaceCulling, b.zOffset, false, false, b.cullBackFaces, b.stencil, b.zOffsetUnits);
        c.render(c.subMeshes[0], false);
        expect(stencils).toEqual([material.stencil, material.stencil]);
        expect(stencils[1]).not.toBe(b.stencil);
    });

    it("draws shadow casters in full when the generator's per-draw options change, then reuses them again", () => {
        const generator = new ShadowGenerator(256, new DirectionalLight("sun", new Vector3(0, -1, 0), scene));
        generator.normalBias = 0.1;
        material.backFaceCulling = false;
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        // the full draws go through with an effect that takes any value (without uniform buffers, the mesh's values are set on the
        // effect too): the depth effect is not built here
        vi.spyOn(generator, "isReady").mockReturnValue(true);
        const setters: Record<string, unknown> = {};
        const effect = new Proxy(setters, {
            get: (target, key) => (typeof key === "string" && key.startsWith("set") ? (target[key] ??= vi.fn()) : target[key as string]),
        }) as unknown as Effect;
        // two casters of the same material and effect: the first one's full draw is the frame's reference for the second one
        const casters = [subMesh, mesh.clone("second")!.subMeshes[0]];
        for (const caster of casters) {
            const wrapper = new DrawWrapper(engine);
            wrapper.effect = effect;
            vi.spyOn(caster, "_getDrawWrapper").mockReturnValue(wrapper);
        }
        const frame = () => {
            nextFrame();
            for (const caster of casters) {
                (generator as any)._renderSubMeshForShadowMap(caster, false);
            }
        };
        frame();
        frame();
        expect(replay).toHaveBeenCalledTimes(1);
        generator.forceBackFacesOnly = true;
        frame();
        expect(replay).toHaveBeenCalledTimes(1);
        frame();
        expect(replay).toHaveBeenCalledTimes(2);
        // and back: the casters recorded with back faces only are drawn in full again, then encoded again
        generator.forceBackFacesOnly = false;
        frame();
        expect(replay).toHaveBeenCalledTimes(2);
        frame();
        expect(replay).toHaveBeenCalledTimes(3);
        // useOpacityTextureForTransparentShadow chooses the texture the full draw binds for the alpha test: the second caster, whose
        // values equal the first one's, is not encoded again with the texture of the other choice
        generator.useOpacityTextureForTransparentShadow = true;
        frame();
        expect(replay).toHaveBeenCalledTimes(3);
        frame();
        expect(replay).toHaveBeenCalledTimes(4);
        // Toggling just the normal bias orientation selects a different depth shader variant.
        generator.useLightFacingNormalBias = true;
        frame();
        expect(replay).toHaveBeenCalledTimes(4);
        frame();
        expect(replay).toHaveBeenCalledTimes(5);
    });
    it("needs a full draw after code of the user ran around a draw of another mesh in the frame, which can change a shared material in place (A, B, C)", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        // A's full draw (beforeEach) is the frame's reference of the material; C, recorded before, compares with it
        expect(unchanged()).toBe(true);
        // B draws another material and changes A's material in place from its observer
        const b = MeshBuilder.CreateBox("B", {}, scene);
        const other = new StandardMaterial("other", scene);
        (other as any)._shaderLanguage = ShaderLanguage.WGSL;
        b.material = other;
        b.onBeforeRenderObservable.add(() => material.diffuseColor.set(1, 0, 0));
        b.render(b.subMeshes[0], false);
        expect(unchanged()).toBe(false);
        // a full draw after it is the reference again
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("needs a full draw after the bind callbacks of the effect of another draw ran in the frame, which can change a shared material in place (A, B, C)", () => {
        // a WebGPU engine calls them when it enables B's draw wrapper, in B's full draw (B is not encoded again, see _canEncodeRecordedDraw)
        Object.assign(engine, { _counters: { numEnableDrawWrapper: 0 } });
        const enableEffect = (effect: object) => {
            const b = new DrawWrapper(engine);
            b.effect = effect as Effect;
            b.materialContext = {} as any;
            WebGPUEngine.prototype.enableEffect.call(engine, b);
        };
        // A's full draw (beforeEach) is the frame's reference of the material; C, recorded before, compares with it
        expect(unchanged()).toBe(true);
        // B's effect changes A's material in place from its bind callback
        enableEffect({ onBind: () => material.diffuseColor.set(1, 0, 0) });
        expect(material.diffuseColor.r).toBe(1);
        expect(unchanged()).toBe(false);
        // a full draw after it is the reference again
        fullDraw();
        expect(unchanged()).toBe(true);
        // the same from an observer of the effect's bind
        const onBindObservable = new Observable<Effect>();
        onBindObservable.add(() => material.diffuseColor.set(0, 1, 0));
        enableEffect({ onBind: null, _onBindObservable: onBindObservable });
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
        // an effect without them runs no code of the user
        enableEffect({ onBind: null, _onBindObservable: new Observable<Effect>() });
        expect(unchanged()).toBe(true);
    });

    it("needs a full draw after the observer of a material an effect was created for ran, which can change a shared material in place", async () => {
        // A's full draw (beforeEach) is the frame's reference of the material; C, recorded before, compares with it
        expect(unchanged()).toBe(true);
        // B is another mesh with another material, whose defines are dirty in the frame: it creates its effect in the middle of the
        // frame and notifies its observer, which changes A's material in place and does not dirty it
        const b = MeshBuilder.CreateBox("B", {}, scene);
        const other = new StandardMaterial("other", scene);
        other.onEffectCreatedObservable.add(() => material.diffuseColor.set(1, 0, 0));
        b.material = other;
        // the effect of B is built once the shaders its material imports are loaded, which is asynchronous
        while (!other.isReadyForSubMesh(b, b.subMeshes[0], false)) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(material.diffuseColor.g).toBe(0);
        expect(unchanged()).toBe(false);
        // a full draw after it is the reference again
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    // a box with a material of its own, and the wait for its effect: the shaders a standard material imports load asynchronously
    const boxWithMaterial = (name: string) => {
        const box = MeshBuilder.CreateBox(name, {}, scene);
        const boxMaterial = new StandardMaterial(name, scene);
        box.material = boxMaterial;
        return { box, boxMaterial };
    };
    const whenCompiled = async (box: Mesh, boxMaterial: Material) => {
        while (!boxMaterial.isReadyForSubMesh(box, box.subMeshes[0], false)) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    };
    // A has two observers; the first compiles B, of the same class. The second has to receive A's effect and sub mesh
    const nestedCompile = async (bHasObserver: boolean) => {
        // the shaders are in memory first, so that B creates its effect inside the observer's own call
        const preload = boxWithMaterial("preload");
        await whenCompiled(preload.box, preload.boxMaterial);
        const a = boxWithMaterial("A");
        const b = boxWithMaterial("B");
        if (bHasObserver) {
            b.boxMaterial.onEffectCreatedObservable.add(() => {});
        }
        const seen: { effect: Effect; subMesh: SubMesh | null }[] = [];
        let nested: Effect | null = null;
        a.boxMaterial.onEffectCreatedObservable.add(() => {
            b.boxMaterial.isReadyForSubMesh(b.box, b.box.subMeshes[0], false);
            nested = b.box.subMeshes[0].effect;
        });
        a.boxMaterial.onEffectCreatedObservable.add((parameters) => seen.push({ ...parameters }));
        await whenCompiled(a.box, a.boxMaterial);
        expect(nested).not.toBeNull();
        expect(seen[0].subMesh).toBe(a.box.subMeshes[0]);
        expect(seen[0].effect).toBe(a.box.subMeshes[0].effect);
    };

    it("gives the next observer of a created effect its own effect when an observer compiles a material without observers", () => nestedCompile(false));

    it("gives the next observer of a created effect its own effect when an observer compiles a material with observers", () => nestedCompile(true));

    it("keeps the references when a material whose observable of created effects has no observers left creates an effect", async () => {
        expect(unchanged()).toBe(true);
        const b = boxWithMaterial("B");
        const observer = b.boxMaterial.onEffectCreatedObservable.add(() => {});
        b.boxMaterial.onEffectCreatedObservable.remove(observer);
        await whenCompiled(b.box, b.boxMaterial);
        expect(b.box.subMeshes[0].effect).not.toBeNull();
        expect(unchanged()).toBe(true);
    });

    it("needs a full draw after an observer of a rendering group ran, which can change a shared material in place between two groups", () => {
        // A draws in group 0, in full: the frame's reference of the material. C, recorded before, compares with it in group 1
        const seen: boolean[] = [];
        vi.spyOn(RenderingGroup.prototype, "render").mockImplementation(function (this: RenderingGroup) {
            if (this.index === 0) {
                fullDraw();
            } else {
                seen.push(unchanged());
            }
        });
        const c = MeshBuilder.CreateBox("C", {}, scene);
        c.renderingGroupId = 1;
        const renderingManager = scene.renderingManager;
        const frame = () => {
            renderingManager.reset();
            renderingManager.dispatch(subMesh);
            renderingManager.dispatch(c.subMeshes[0]);
            renderingManager.render(null, null, false, false);
        };
        frame();
        // an observer before group 1 changes the material in place
        const before = scene.onBeforeRenderingGroupObservable.add((info) => info.renderingGroupId === 1 && material.diffuseColor.set(1, 0, 0));
        frame();
        scene.onBeforeRenderingGroupObservable.remove(before);
        // an observer after group 0 does too
        scene.onAfterRenderingGroupObservable.add((info) => info.renderingGroupId === 0 && material.diffuseColor.set(0, 1, 0));
        frame();
        expect(seen).toEqual([true, false, false]);
    });

    it("needs a full draw after the observers of the sprites or the particles of a rendering group, or its callback before the transparent meshes, ran, which can change a shared material in place within the group", () => {
        // A's full draw before the transparent meshes of the group is the frame's reference of the material; C, transparent and recorded
        // before, compares with it
        // the component of the sprites adds their observers to the scene, as a sprite manager does
        scene._addComponent(new SpriteSceneComponent(scene));
        const group = new RenderingGroup(0, scene);
        // a layer mask the camera excludes: the group notifies the observers of the scene around its sprites and its particles
        // without rendering any of them, which ends the epoch of the references by itself (see the next test)
        group.dispatchSprites({ layerMask: 0, render: () => {} } as any);
        group.dispatchParticles({ layerMask: 0, emitter: {}, render: () => 0 } as any);
        const seen: boolean[] = [];
        const frame = () => {
            fullDraw();
            group.render(null, true, true, null, false, false, false, true, () => void seen.push(unchanged()));
        };
        frame();
        const change = () => material.diffuseColor.set(1, 0, 0);
        for (const observable of [
            scene.onBeforeSpritesRenderingObservable,
            scene.onAfterSpritesRenderingObservable,
            scene.onBeforeParticlesRenderingObservable,
            scene.onAfterParticlesRenderingObservable,
        ]) {
            const observer = observable.add(change);
            frame();
            observable.remove(observer);
        }
        group.onBeforeTransparentRendering = change;
        frame();
        expect(seen).toEqual([true, false, false, false, false, false]);
    });

    it("needs a full draw after the particles or the sprites of a rendering group rendered, which run code of the user the group does not see", () => {
        // A's full draw before the transparent meshes of the group is the frame's reference of the material; C, transparent and
        // recorded before, compares with it
        // the component of the sprites adds their observers to the scene, as a sprite manager does
        scene._addComponent(new SpriteSceneComponent(scene));
        const group = new RenderingGroup(0, scene);
        const sprites = new RenderingGroup(0, scene);
        // a system runs its own observers around its draws, and a manager a sprite's animation-end callback: code of the user the
        // group does not see, which changes the material in place and does not dirty it
        const change = () => material.diffuseColor.set(1, 0, 0);
        group.dispatchParticles({ layerMask: 0, emitter: {}, render: () => (change(), 0) } as any);
        group.dispatchParticles({ layerMask: 0x0fffffff, emitter: {}, render: () => (change(), 0) } as any);
        sprites.dispatchSprites({ layerMask: 0x0fffffff, render: () => change() } as any);
        const seen: boolean[] = [];
        const frame = (rendered: RenderingGroup) => {
            material.diffuseColor.set(1, 1, 1);
            fullDraw();
            rendered.render(null, true, true, null, false, false, false, true, () => void seen.push(unchanged()));
        };
        // a group whose systems another layer mask excludes renders none of them, and a group with no particles and no sprites
        // renders none: nothing of the user runs between their draws
        const excluded = new RenderingGroup(0, scene);
        excluded.dispatchParticles({ layerMask: 0, emitter: {}, render: () => (change(), 0) } as any);
        frame(excluded);
        expect(material.diffuseColor.g).toBe(1);
        frame(new RenderingGroup(0, scene));
        expect(material.diffuseColor.g).toBe(1);
        // a system that renders, and a manager that renders
        frame(group);
        expect(material.diffuseColor.g).toBe(0);
        frame(sprites);
        expect(material.diffuseColor.g).toBe(0);
        expect(seen).toEqual([true, true, false, false]);
    });

    it("sees whether the GPU texture of a texture of the material uses its mipmaps, set in the frame after the reference draw", () => {
        const internal = material.diffuseTexture!.getInternalTexture()!;
        // a mipmapped, trilinear texture: the sampler of a full bind reads its mips
        internal.useMipMaps = true;
        internal.samplingMode = Constants.TEXTURE_TRILINEAR_SAMPLINGMODE;
        fullDraw();
        expect(unchanged()).toBe(true);
        // turned off in the same frame without dirtying the material: a full bind clamps the sampler to the first mip
        internal.useMipMaps = false;
        expect(unchanged()).toBe(false);
        // the textures version only grows: turned on again, the draw still needs a full one, which is the reference again
        internal.useMipMaps = true;
        expect(unchanged()).toBe(false);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    it("does not encode again a draw of a mesh the batch does not render itself, which a full draw skips", () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        (material as any)._shaderLanguage = ShaderLanguage.WGSL;
        vi.spyOn(mesh as any, "_getUnchangedRecordedDraw").mockReturnValue(subMesh._drawWrapper);
        vi.spyOn(engine, "_canEncodeRecordedDraw").mockReturnValue(true);
        const replay = vi.spyOn(engine, "_replayRecordedDraw").mockReturnValue(true);
        // still rendered while not visible (an active mesh kept by freezeActiveMeshes): the batch does not render it itself
        mesh.isVisible = false;
        mesh.render(subMesh, false);
        expect(replay).not.toHaveBeenCalled();
        mesh.isVisible = true;
        mesh.render(subMesh, false);
        expect(replay).toHaveBeenCalledTimes(1);
    });

    it("does not keep a draw of a mesh the batch does not render itself, whose full bind leaves the values of the last frame in its slot", async () => {
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        // a material whose draws are encoded again: only that predicate matters here, and the effect of the sub mesh is the one its
        // real readiness check builds (a NullEngine never marks a raw texture ready, which that check waits for)
        material.diffuseTexture!.getInternalTexture()!.isReady = true;
        vi.spyOn(material, "_canReplayRecordedDraw").mockReturnValue(true);
        const keep = vi.spyOn(mesh, "_keepRecordedDraw");
        // a full bind reads the matrices a camera computes, and the effect of the sub mesh is built once the shaders the material
        // imports are loaded, which is asynchronous
        scene.updateTransformMatrix(true);
        while (!material.isReadyForSubMesh(mesh, subMesh, false)) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(subMesh._drawWrapper.effect!.isReady()).toBe(true);

        // still rendered while not visible (an active mesh kept by freezeActiveMeshes): the batch does not render it itself, so its
        // full draw binds but submits nothing, and the slot it would publish as the frame's reference keeps the bytes of the last
        // frame, which a draw of another mesh with the same material would then be encoded again with
        mesh.isVisible = false;
        mesh.render(subMesh, false);
        expect(keep).not.toHaveBeenCalled();
        expect(material._getRecordedDrawReference(subMesh._drawWrapper.effect!)).toBeNull();

        // visible: the batch renders it itself, and its full draw submits the values it publishes
        mesh.isVisible = true;
        mesh.render(subMesh, false);
        expect(keep).toHaveBeenCalledTimes(1);
        expect(material._getRecordedDrawReference(subMesh._drawWrapper.effect!)).toBe(subMesh._drawWrapper);
    });

    it("needs a full draw after the code of the user ran around the draw of a shadow map caster, which can change a shared material in place", async () => {
        const sun = new DirectionalLight("sun", new Vector3(0, -1, 0), scene);
        const generator = new ShadowGenerator(256, sun);
        vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
        // a NullEngine never marks a raw texture ready, which the readiness check of the material waits for
        material.diffuseTexture!.getInternalTexture()!.isReady = true;
        scene.updateTransformMatrix(true);
        generator.addShadowCaster(mesh);
        // the depth effect of the caster is built once the shaders the generator imports are loaded, which is asynchronous
        while (!generator.isReady(subMesh, false, false)) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
        // a new frame, where A's full draw is the reference of the material with both lights bound, and C, recorded before, compares
        // with it (a sub mesh is drawn once per frame in a shadow map)
        const frame = () => {
            scene.incrementRenderId();
            sun._renderId = scene.getRenderId();
            fullDraw();
            expect(unchanged()).toBe(true);
        };
        // the caster draws in the shadow map and changes the material in place, which does not dirty it: only the epoch of the
        // references sees it, and a full draw after it is the reference again
        const draw = () => {
            (generator as any)._renderSubMeshForShadowMap(subMesh, false);
            expect(material.diffuseColor.g).toBe(0);
            expect(unchanged()).toBe(false);
            fullDraw();
            expect(unchanged()).toBe(true);
        };

        // a caster with a draw observer is not encoded again, and its full draw notifies the observer in the shadow map too
        frame();
        mesh.onBeforeDrawObservable.add(() => material.diffuseColor.set(1, 0, 0));
        draw();

        // customAllowRendering is the same kind of boundary, and it runs for every caster, before its draw is checked
        frame();
        mesh.onBeforeDrawObservable.clear();
        material.diffuseColor.set(1, 1, 1);
        generator.customAllowRendering = () => {
            material.diffuseColor.set(1, 0, 0);
            return true;
        };
        draw();
    });

    it("does not encode again a draw recorded with another scene uniform buffer than the one bound, which a scene rendered twice in a frame takes (an RTT of two active cameras)", () => {
        // C's draw was recorded in the first render, with the first scene uniform buffer
        const first = scene.getSceneUniformBuffer();
        expect(unchanged()).toBe(true);
        // the second render takes another scene uniform buffer, and a full draw of the material with the same effect is its reference
        const second = scene.createSceneUniformBuffer();
        scene.setSceneUniformBuffer(second);
        const other = MeshBuilder.CreateBox("other", {}, scene);
        other.material = material;
        const otherWrapper = new DrawWrapper(engine);
        otherWrapper.effect = drawWrapper.effect;
        other._keepRecordedDraw(otherWrapper, other.subMeshes[0], material, other, true);
        expect(material._getRecordedDrawReference(drawWrapper.effect!)).toBe(otherWrapper);
        // C's bind groups hold the first scene uniform buffer: it is drawn in full
        expect(unchanged()).toBe(false);
        scene.setSceneUniformBuffer(first);
        fullDraw();
        expect(unchanged()).toBe(true);
    });

    describe("node materials", () => {
        // a mesh-id block of the user: its bind writes a value of the mesh that no recorded draw checks
        class MeshIdBlock extends NodeMaterialBlock {
            constructor(name: string) {
                super(name, NodeMaterialBlockTargets.Fragment);
                this.registerOutput("output", NodeMaterialBlockConnectionPointTypes.Float);
            }
            public get output() {
                return this._outputs[0];
            }
            protected override _buildBlock(state: NodeMaterialBuildState) {
                super._buildBlock(state);
                state.sharedData.bindableBlocks.push(this);
                state._emitUniformFromString("meshId", NodeMaterialBlockConnectionPointTypes.Float);
                state.compilationString += `${state._declareOutput(this.output)} = meshId;\n`;
                return this;
            }
            public override bind(effect: Effect, _nodeMaterial: NodeMaterial, bound?: Mesh) {
                effect.setFloat("meshId", bound?.metadata?.id ?? 0);
            }
        }
        // the same block with its bind as a class field (`bind = (...) => {...}`): a property of each block, not of its class, whose
        // prototype chain has only the bind of NodeMaterialBlock
        class MeshIdFieldBlock extends NodeMaterialBlock {
            constructor(name: string) {
                super(name, NodeMaterialBlockTargets.Fragment);
                this.registerOutput("output", NodeMaterialBlockConnectionPointTypes.Float);
                // what the class field compiles to
                this.bind = (effect: Effect, _nodeMaterial: NodeMaterial, bound?: Mesh) => effect.setFloat("meshId", bound?.metadata?.id ?? 0);
            }
            public get output() {
                return this._outputs[0];
            }
            protected override _buildBlock(state: NodeMaterialBuildState) {
                super._buildBlock(state);
                state.sharedData.bindableBlocks.push(this);
                state._emitUniformFromString("meshId", NodeMaterialBlockConnectionPointTypes.Float);
                state.compilationString += `${state._declareOutput(this.output)} = meshId;\n`;
                return this;
            }
        }
        // a texture block whose bind the user overrides
        class TintedTextureBlock extends TextureBlock {
            public override bind(effect: Effect) {
                super.bind(effect);
            }
        }

        // a node material that shows a texture, with what a case adds to its alpha
        async function nodeMaterialAsync(textureBlockClass: typeof TextureBlock, alpha?: (output: FragmentOutputBlock) => void) {
            const node = new NodeMaterial("node", scene);
            const position = new InputBlock("position");
            position.setAsAttribute("position");
            const world = new InputBlock("world");
            world.setAsSystemValue(NodeMaterialSystemValues.World);
            const viewProjection = new InputBlock("viewProjection");
            viewProjection.setAsSystemValue(NodeMaterialSystemValues.ViewProjection);
            const worldPosition = new TransformBlock("worldPosition");
            position.output.connectTo(worldPosition.vector);
            world.output.connectTo(worldPosition.transform);
            const clipPosition = new TransformBlock("clipPosition");
            worldPosition.output.connectTo(clipPosition.vector);
            viewProjection.output.connectTo(clipPosition.transform);
            const vertexOutput = new VertexOutputBlock("vertexOutput");
            clipPosition.output.connectTo(vertexOutput.vector);
            const uv = new InputBlock("uv");
            uv.setAsAttribute("uv");
            const textureBlock = new textureBlockClass("texture");
            // a texture of its own: the block's setter dirties every material that has the texture it takes, A's too
            textureBlock.texture = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene) as any;
            uv.output.connectTo(textureBlock.uv);
            const fragmentOutput = new FragmentOutputBlock("fragmentOutput");
            textureBlock.rgb.connectTo(fragmentOutput.rgb);
            alpha?.(fragmentOutput);
            node.addOutputNode(vertexOutput);
            node.addOutputNode(fragmentOutput);
            const built = new Promise<void>((resolve, reject) => {
                node.onBuildObservable.addOnce(() => resolve());
                node.onBuildErrorObservable.addOnce((error) => reject(new Error(error)));
            });
            node.build();
            await built;
            return node;
        }

        it("runs code of the user on a bind only with a block or a bind of the user, or a value callback, not with the blocks of the engine", async () => {
            expect((await nodeMaterialAsync(TextureBlock))._runsCodeOnBind()).toBe(false);
            const withBlock = await nodeMaterialAsync(TextureBlock, (output) => new MeshIdBlock("meshId").output.connectTo(output.a));
            expect(withBlock._runsCodeOnBind()).toBe(true);
            expect(withBlock._canReplayRecordedDraw()).toBe(false);
            expect((await nodeMaterialAsync(TintedTextureBlock))._runsCodeOnBind()).toBe(true);
            const withCallback = await nodeMaterialAsync(TextureBlock, (output) => {
                const value = new InputBlock("value", undefined, NodeMaterialBlockConnectionPointTypes.Float);
                value.valueCallback = () => 1;
                value.output.connectTo(output.a);
            });
            expect(withCallback._runsCodeOnBind()).toBe(true);
        });

        it("runs code of the user on a bind of the block's own, which a class field of the user declares, not its class", async () => {
            const withField = await nodeMaterialAsync(TextureBlock, (output) => new MeshIdFieldBlock("meshId").output.connectTo(output.a));
            expect(withField._runsCodeOnBind()).toBe(true);
            (withField as any)._shaderLanguage = ShaderLanguage.WGSL;
            expect(withField._canReplayRecordedDraw()).toBe(false);
        });

        it("never encodes again without binding a node material whose light block or PBR block has an explicit light, whose buffers no recorded draw checks", async () => {
            const node = await nodeMaterialAsync(TextureBlock);
            (node as any)._shaderLanguage = ShaderLanguage.WGSL;
            const first = new DirectionalLight("first", new Vector3(0, -1, 0), scene);
            const second = new DirectionalLight("second", new Vector3(1, -1, 0), scene);
            const forcedBindableBlocks: NodeMaterialBlock[] = (node as any)._sharedData.forcedBindableBlocks;
            for (const block of [new LightBlock("light"), new PBRMetallicRoughnessBlock("pbr")]) {
                // as the build of a material with the block registers it
                forcedBindableBlocks.push(block);
                // the lights of the mesh, which a recorded draw checks
                expect(node._canReplayRecordedDraw()).toBe(true);
                // an explicit light, then another one of the same type, set without dirtying the material: a full bind binds its buffers
                block.light = first;
                expect(node._canReplayRecordedDraw()).toBe(false);
                block.light = second;
                expect(node._canReplayRecordedDraw()).toBe(false);
                block.light = null;
                expect(node._canReplayRecordedDraw()).toBe(true);
                forcedBindableBlocks.pop();
            }
        });

        it("needs a full draw after a draw of a node material whose block of the user writes a value of the mesh (A and B share it, only B's id changes)", async () => {
            vi.spyOn(engine, "_recordsDraws", "get").mockReturnValue(true);
            const node = await nodeMaterialAsync(TextureBlock, (output) => new MeshIdBlock("meshId").output.connectTo(output.a));
            (node as any)._shaderLanguage = ShaderLanguage.WGSL;
            const b = MeshBuilder.CreateBox("B", {}, scene);
            b.metadata = { id: 2 };
            b.material = node;
            // B's draw is not encoded again, and the frame's references kept before it no longer stand
            expect(unchanged()).toBe(true);
            b.render(b.subMeshes[0], false);
            expect(b.subMeshes[0]._drawWrapper._recordedMaterial).toBeNull();
            expect(unchanged()).toBe(false);
        });
    });
});
