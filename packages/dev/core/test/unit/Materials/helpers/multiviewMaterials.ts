import { vi } from "vitest";

import { Camera } from "core/Cameras/camera";
import { FreeCamera } from "core/Cameras/freeCamera";
import { TargetCamera } from "core/Cameras/targetCamera";
import { NullEngine } from "core/Engines/nullEngine";
import { PointLight } from "core/Lights/pointLight";
import { BackgroundMaterial } from "core/Materials/Background/backgroundMaterial";
import { type Effect } from "core/Materials/effect";
import { type Material } from "core/Materials/material";
import { OpenPBRMaterial } from "core/Materials/PBR/openpbrMaterial";
import { PBRMaterial } from "core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "core/Materials/standardMaterial";
import { MultiviewRenderTarget } from "core/Materials/Textures/MultiviewRenderTarget";
import { RenderTargetTexture } from "core/Materials/Textures/renderTargetTexture";
import { Vector3 } from "core/Maths/math.vector";
import { CreateBox } from "core/Meshes/Builders/boxBuilder";
import { type Mesh } from "core/Meshes/mesh";
import { Scene } from "core/scene";

import "core/Engines/Extensions/engine.multiview";
import "core/ShadersWGSL/background.fragment";
import "core/ShadersWGSL/background.vertex";
import "core/ShadersWGSL/default.fragment";
import "core/ShadersWGSL/default.vertex";
import "core/ShadersWGSL/openpbr.fragment";
import "core/ShadersWGSL/openpbr.vertex";
import "core/ShadersWGSL/pbr.fragment";
import "core/ShadersWGSL/pbr.vertex";

/** A scene of a NullEngine standing for a WebGPU engine, whose camera renders both eyes at once (multiview) or one view */
export interface IWebGPUStereoScene {
    engine: NullEngine;
    scene: Scene;
    /** the camera rendering both eyes, or the single view */
    camera: FreeCamera;
    /** a texture rendering the scene, sampled in projection mode by refraction (transmission), which asks for the view of each eye */
    background: RenderTargetTexture;
}

/**
 * Creates a scene whose materials compile their WGSL shaders, with a camera rendering both eyes at once or one view
 * @param multiview whether the camera renders both eyes at once (into a 2-view target)
 * @returns the scene
 */
export function CreateWebGPUStereoScene(multiview: boolean): IWebGPUStereoScene {
    const engine = new NullEngine({ renderWidth: 128, renderHeight: 128, textureSize: 128, deterministicLockstep: false, lockstepMaxSteps: 1, enableMultiview: true });
    // the materials compile WGSL shaders for a WebGPU engine
    Object.defineProperty(engine, "isWebGPU", { value: true });
    engine.getCaps().textureLOD = true;
    // NullEngine has no GPU to generate the mipmaps of the eye layers with
    vi.spyOn(engine, "generateMipmaps").mockImplementation(() => {});
    const scene = new Scene(engine);
    new PointLight("light", new Vector3(0, 3, 0), scene);

    const head = new Vector3(0, 1.6, 0);
    const camera = new FreeCamera("xr", head.clone(), scene);
    if (multiview) {
        camera.cameraRigMode = Camera.RIG_MODE_CUSTOM;
        camera._rigCameras = [-1, 1].map((side, index) => {
            const eye = new TargetCamera(`eye${index}`, head.add(new Vector3(side * 0.032, 0, 0)), scene);
            eye.isRigCamera = true;
            eye.rigParent = camera;
            return eye;
        });
        camera.outputRenderTarget = new MultiviewRenderTarget(scene, { width: 128, height: 128 });
        camera._renderingMultiview = true;
    }
    scene.activeCamera = camera;

    const background = new RenderTargetTexture("background", 64, scene, { generateMipMaps: true });
    background.renderList = [CreateBox("wall", { size: 1 }, scene)];

    return { engine, scene, camera, background };
}

/** A material whose WGSL shaders select per-eye data in multiview */
export interface IMaterialVariant {
    name: string;
    /** the define and the sampler of the view of each eye in the layers of a texture array, if the material samples them */
    eyeLayers?: { define: string; sampler: string };
    create(stereoScene: IWebGPUStereoScene): Material;
}

function CreateCubeTexture(scene: Scene): RenderTargetTexture {
    const texture = new RenderTargetTexture("cube", 16, scene, { isCube: true, generateMipMaps: true });
    // a cube render target texture is ready once it rendered, which the scene does not do here
    vi.spyOn(texture, "isReady").mockReturnValue(true);
    vi.spyOn(texture, "isReadyOrNotBlocking").mockReturnValue(true);
    // NullEngine creates no texture for a cube render target texture
    vi.spyOn(texture, "isCube", "get").mockReturnValue(true);
    return texture;
}

/** The materials (and their features reading the position of the eye) checked */
export const MaterialVariants: IMaterialVariant[] = [
    {
        name: "StandardMaterial",
        create: ({ scene }) => new StandardMaterial("material", scene),
    },
    {
        name: "StandardMaterial with a cube reflection",
        create: ({ scene }) => {
            const material = new StandardMaterial("material", scene);
            material.reflectionTexture = CreateCubeTexture(scene);
            return material;
        },
    },
    {
        name: "PBRMaterial",
        create: ({ scene }) => {
            const material = new PBRMaterial("material", scene);
            material.reflectionTexture = CreateCubeTexture(scene);
            return material;
        },
    },
    {
        name: "PBRMaterial with refraction",
        eyeLayers: { define: "SS_REFRACTIONMAP_EYE_LAYERS", sampler: "refractionSampler" },
        create: ({ scene, background }) => {
            const material = new PBRMaterial("material", scene);
            material.reflectionTexture = CreateCubeTexture(scene);
            material.subSurface.isRefractionEnabled = true;
            material.subSurface.refractionTexture = background;
            return material;
        },
    },
    {
        name: "PBRMaterial with refraction (thickness as depth, automatic LOD)",
        eyeLayers: { define: "SS_REFRACTIONMAP_EYE_LAYERS", sampler: "refractionSampler" },
        create: ({ scene, background }) => {
            const material = new PBRMaterial("material", scene);
            material.reflectionTexture = CreateCubeTexture(scene);
            material.subSurface.isRefractionEnabled = true;
            material.subSurface.refractionTexture = background;
            material.subSurface.useThicknessAsDepth = true;
            background.lodGenerationScale = 1;
            (background as any).lodLevelInAlpha = true;
            return material;
        },
    },
    {
        name: "OpenPBRMaterial",
        create: ({ scene }) => {
            const material = new OpenPBRMaterial("material", scene);
            // OpenPBR has no public reflection texture: its environment is the radiance texture
            material._radianceTexture = CreateCubeTexture(scene);
            return material;
        },
    },
    {
        name: "OpenPBRMaterial with transmission",
        eyeLayers: { define: "REFRACTED_BACKGROUND_EYE_LAYERS", sampler: "backgroundRefractionSampler" },
        create: ({ scene, background }) => {
            const material = new OpenPBRMaterial("material", scene);
            material.transmissionWeight = 1;
            material.backgroundRefractionTexture = background;
            return material;
        },
    },
    {
        name: "OpenPBRMaterial with transmission (single sample)",
        eyeLayers: { define: "REFRACTED_BACKGROUND_EYE_LAYERS", sampler: "backgroundRefractionSampler" },
        create: ({ scene, background }) => {
            const material = new OpenPBRMaterial("material", scene);
            material.transmissionWeight = 1;
            material.backgroundRefractionTexture = background;
            material.refractionHighQualityBlur = false;
            return material;
        },
    },
    {
        name: "OpenPBRMaterial with dispersion",
        eyeLayers: { define: "REFRACTED_BACKGROUND_EYE_LAYERS", sampler: "backgroundRefractionSampler" },
        create: ({ scene, background }) => {
            const material = new OpenPBRMaterial("material", scene);
            material.transmissionWeight = 1;
            material.transmissionDispersionScale = 1;
            material.backgroundRefractionTexture = background;
            return material;
        },
    },
    {
        name: "OpenPBRMaterial with dispersion (one sample per channel)",
        eyeLayers: { define: "REFRACTED_BACKGROUND_EYE_LAYERS", sampler: "backgroundRefractionSampler" },
        create: ({ scene, background }) => {
            const material = new OpenPBRMaterial("material", scene);
            material.transmissionWeight = 1;
            material.transmissionDispersionScale = 1;
            material.backgroundRefractionTexture = background;
            material.refractionHighQualityBlur = false;
            return material;
        },
    },
    {
        name: "BackgroundMaterial",
        create: ({ scene }) => new BackgroundMaterial("material", scene),
    },
    {
        name: "BackgroundMaterial with a projected ground",
        create: ({ scene }) => {
            const material = new BackgroundMaterial("material", scene);
            material.reflectionTexture = CreateCubeTexture(scene);
            material.enableGroundProjection = true;
            return material;
        },
    },
];

/**
 * Compiles a material for a mesh of a scene
 * @param stereoScene the scene
 * @param variant the material
 * @param eyeLayers whether the background texture renders the view of each eye into the layers of a texture array (multiview)
 * @returns the mesh and the effect the material compiled
 */
export function CompileVariant(stereoScene: IWebGPUStereoScene, variant: IMaterialVariant, eyeLayers: boolean): { mesh: Mesh; effect: Effect } {
    const { scene, background } = stereoScene;
    const material = variant.create(stereoScene);
    const mesh = CreateBox("box", { size: 1 }, scene);
    mesh.material = material;
    scene.updateTransformMatrix();
    background._renderEyeLayersInMultiview = eyeLayers;
    background.render();
    const subMesh = mesh.subMeshes[0];
    material.isReadyForSubMesh(mesh, subMesh);
    const effect = subMesh.effect;
    if (!effect) {
        throw new Error(`${variant.name} has no effect`);
    }
    return { mesh, effect };
}
