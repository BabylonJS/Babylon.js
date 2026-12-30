import { expect, type Page } from "@playwright/test";
import { getGlobalConfig, evaluateInitEngine, evaluateDisposeEngine } from "@tools/test-tools";
import { skipOnPublishedBuildsUpToAsync } from "./publishedBuild.utils";

/** The outline coverage (0 to 1) along a run of pixels, from the mesh edge outward. */
type EdgeRun = number[];

/** The outline around a thin bar and a square, read along a row through both and a column through the square. */
type WidthCase = {
    thickness: number;
    /** Left of the bar, right of the bar, left of the square, right of the square, below and above the square. */
    edges: EdgeRun[];
    /** The highest coverage inside the bar and the square. */
    insideMax: number;
    /** The highest coverage far from any mesh. */
    farMax: number;
};

/** The outline around a disc. */
type DiscCase = {
    thickness: number;
    radius: number;
    /** Pixels whose coverage is neither 0 nor 1. */
    partialCount: number;
    /** Pixels whose coverage is 1. */
    fullCount: number;
    /** The sum of the coverage of every pixel. */
    coverageSum: number;
};

/** The outline around a square whose left half is hidden by an unselected plane in front, and whose right half has an unselected plane behind. */
type OcclusionCase = {
    thickness: number;
    occlusionStrength: number;
    /** The outline left of the square, over the plane in front, and right of the square, over the plane behind. */
    hiddenEdge: EdgeRun;
    visibleEdge: EdgeRun;
};

/** The outline where a selected square overlaps another selection behind it. */
type OverlapCase = {
    thickness: number;
    /** From the edge of the square in front outward, over the square behind, and from the same edge inward. */
    overBack: EdgeRun;
    insideFront: EdgeRun;
};

/** The outline at the vertical boundary between two overlapping selections, read along a row from the boundary outward. */
type BoundaryCase = {
    thickness: number;
    /** Left of the boundary, from the boundary outward, and right of it. */
    left: EdgeRun;
    right: EdgeRun;
};

/** The outline between a visible selection and a selection hidden behind an unselected plane, a few pixels apart. */
type HiddenNeighborCase = {
    thickness: number;
    occlusionStrength: number;
    /** The pixels between the two selections, over the plane, from the visible selection's edge outward. */
    between: number[];
    /** The outline of the hidden selection beyond its other side, over the plane. */
    hiddenEdge: EdgeRun;
};

/** The outline across a diagonal boundary between two selections. */
type DiagonalCase = {
    thickness: number;
    /** Along a row, from next to the boundary outward over the selection behind, and from inside the one in front inward. */
    overBack: EdgeRun;
    insideFront: EdgeRun;
};

/** The outline around two identical discs, selected as different selections, with a multisampled mask requested. */
type MultisampleCase = {
    thickness: number;
    radius: number;
    /** The sum of the coverage around each disc. */
    coverageSums: number[];
};

/** Everything the selection outline layer tests read back. */
export type SelectionOutlineResults = {
    widths: WidthCase[];
    disc: DiscCase;
    occlusion: OcclusionCase;
    overlap: OverlapCase;
    /** Two overlapping planes, tilted so that their depth changes from row to row more than between the two planes. */
    sloped: BoundaryCase;
    /** The same planes, the one in front turned by 45 degrees within its plane, so their boundary is diagonal. */
    slopedDiagonal: DiagonalCase;
    /** A selection in front of another, both behind the position of an orthographic camera, with camera space depths. */
    negativeDepth: OverlapCase;
    /** A selection of two meshes at different depths, next to a selection in front of the one it touches. */
    groupedDepths: OverlapCase;
    hiddenNeighbor: HiddenNeighborCase;
    /** A small selection drawn last over a larger one with depth occlusion disabled: their boundary is shared. */
    unordered: BoundaryCase;
    multisample: MultisampleCase;
    gpuErrors: string[];
    /** Why the device cannot run the test, if it cannot. */
    unsupported?: string;
};

/**
 * The thicknesses the width test draws: one pixel, a fractional width, a width wider than the bar it surrounds, and the
 * largest thickness, which also checks that the outline pass covers the whole outline when it only draws around the selection.
 */
const WidthThicknesses = [1, 2.5, 8, 31];
/** Pixels read beyond each edge: more than the widest outline. */
const EdgeRunLength = 36;

/**
 * Render selection outlines with an orthographic camera that maps one world unit to one pixel, so mesh edges fall on
 * pixel boundaries, and read back the outline coverage. The meshes and the background are shades of green and the
 * outline is white, so the red channel is the outline coverage whatever the channel order of the readback is. Every
 * mesh is symmetric about the middle row of the image, so the result does not depend on whether readback rows run up or down.
 * @param page the page whose engine renders
 * @param engineName "webgl2" or "webgpu"
 * @returns the coverage read back for each case
 */
export const renderSelectionOutlinesAsync = async (page: Page, engineName: string): Promise<SelectionOutlineResults> => {
    await page.goto(getGlobalConfig().baseUrl + "/empty.html", { waitUntil: "load" });
    await page.waitForSelector("#babylon-canvas");
    await page.waitForFunction(() => !!window.BABYLON?.SelectionOutlineLayer);
    await skipOnPublishedBuildsUpToAsync(page, "9.40.0");
    await page.evaluate(evaluateInitEngine, { engineName });

    try {
        return await page.evaluate(
            async ({ widthThicknesses, edgeRunLength }) => {
                const B = window.BABYLON;
                const engine = window.engine!;
                const gpuErrors: string[] = [];
                // The selection ids and depths are stored in a float mask. With a byte mask every selection has the same id.
                if (!engine.getCaps().textureFloatRender && !engine.getCaps().textureHalfFloatRender) {
                    return {
                        widths: [],
                        disc: null!,
                        occlusion: null!,
                        overlap: null!,
                        sloped: null!,
                        slopedDiagonal: null!,
                        negativeDepth: null!,
                        groupedDepths: null!,
                        hiddenNeighbor: null!,
                        unordered: null!,
                        multisample: null!,
                        gpuErrors,
                        unsupported: "Requires float render targets",
                    };
                }
                const device = (engine as unknown as { _device?: GPUDevice })._device;
                device?.addEventListener("uncapturederror", (event) => gpuErrors.push((event as GPUUncapturedErrorEvent).error.message));

                type Scene = InstanceType<typeof B.Scene>;
                type SelectionOutlineLayer = InstanceType<typeof B.SelectionOutlineLayer>;

                engine.setHardwareScalingLevel(1);
                engine.resize();
                const width = engine.getRenderWidth();
                const height = engine.getRenderHeight();
                const centerX = Math.floor(width / 2);
                const centerY = Math.floor(height / 2);

                const createScene = () => {
                    const scene = new B.Scene(engine);
                    scene.clearColor = new B.Color4(0, 0.6, 0, 1);
                    const camera = new B.FreeCamera("camera", new B.Vector3(0, 0, -10), scene);
                    camera.setTarget(B.Vector3.Zero());
                    camera.mode = B.Camera.ORTHOGRAPHIC_CAMERA;
                    camera.orthoLeft = -width / 2;
                    camera.orthoRight = width / 2;
                    camera.orthoBottom = -height / 2;
                    camera.orthoTop = height / 2;
                    camera.minZ = 1;
                    camera.maxZ = 20;
                    return scene;
                };
                // A plane covering the pixels [x0, x1) x [y0, y1), at depth z, in an unlit shade of green
                const createRectangle = (scene: Scene, name: string, x0: number, x1: number, y0: number, y1: number, z: number, green: number) => {
                    const plane = B.MeshBuilder.CreatePlane(name, { width: x1 - x0, height: y1 - y0 }, scene);
                    plane.position.set((x0 + x1) / 2 - width / 2, (y0 + y1) / 2 - height / 2, z);
                    const material = new B.StandardMaterial(name, scene);
                    material.disableLighting = true;
                    material.emissiveColor = new B.Color3(0, green, 0);
                    plane.material = material;
                    return plane;
                };
                const createLayer = (scene: Scene, thickness: number, useDepthOcclusion: boolean, mainTextureSamples = 1, storeCameraSpaceZ = false) => {
                    const layer = new B.SelectionOutlineLayer("outline", scene, {
                        useDepthOcclusion,
                        mainTextureSamples,
                        storeCameraSpaceZ,
                        outlineMethod: B.Constants.OUTLINELAYER_SAMPLING_ANTIALIASED,
                    });
                    layer.outlineColor = new B.Color3(1, 1, 1);
                    layer.outlineThickness = thickness;
                    return layer;
                };

                // Render through the engine's render loop, which begins and ends each frame, and read the canvas during a
                // frame: a WebGPU canvas texture cannot be read once the frame is presented.
                const renderAndReadAsync = async (scene: Scene, layer: SelectionOutlineLayer) => {
                    let framesLeft = 60;
                    let read: Promise<ArrayBufferView> | null = null;
                    await new Promise<void>((resolve, reject) => {
                        engine.runRenderLoop(() => {
                            try {
                                // Wait for the layer and every mesh to be ready, then render a few more frames
                                if (framesLeft > 3 && scene.isReady() && layer.isLayerReady()) {
                                    framesLeft = 3;
                                }
                                if (--framesLeft === 0) {
                                    scene.onAfterRenderObservable.addOnce(() => {
                                        read = engine.readPixels(0, 0, width, height);
                                    });
                                }
                                scene.render();
                                if (framesLeft === 0) {
                                    engine.stopRenderLoop();
                                    resolve();
                                }
                            } catch (error) {
                                engine.stopRenderLoop();
                                reject(error);
                            }
                        });
                    });
                    const data = await read!;
                    const pixels = new Uint8Array(data.buffer, data.byteOffset, width * height * 4);
                    // The outline is white over meshes and a background that are shades of green, so red (or blue, in a BGRA
                    // readback) is the outline coverage
                    return (x: number, y: number) => pixels[(y * width + x) * 4] / 255;
                };
                const run = (coverage: (x: number, y: number) => number, x: number, y: number, dx: number, dy: number) => {
                    const values: number[] = [];
                    for (let i = 0; i < edgeRunLength; ++i) {
                        values.push(coverage(x + i * dx, y + i * dy));
                    }
                    return values;
                };

                // A bar 3 pixels wide, narrower than the widest outline, and a square, both selected as one selection
                const barX0 = centerX - 100;
                const barX1 = barX0 + 3;
                const squareX0 = centerX + 40;
                const squareX1 = squareX0 + 60;
                const squareY0 = centerY - 30;
                const squareY1 = centerY + 30;
                const squareCenterX = squareX0 + 30;
                const widths = [];
                for (const thickness of widthThicknesses) {
                    const scene = createScene();
                    const bar = createRectangle(scene, "bar", barX0, barX1, centerY - 40, centerY + 40, 0, 0);
                    const square = createRectangle(scene, "square", squareX0, squareX1, squareY0, squareY1, 0, 0);
                    const layer = createLayer(scene, thickness, false);
                    layer.addSelection([bar, square]);
                    const coverage = await renderAndReadAsync(scene, layer);
                    let insideMax = 0;
                    for (let x = barX0; x < barX1; ++x) {
                        insideMax = Math.max(insideMax, coverage(x, centerY));
                    }
                    for (let x = squareX0; x < squareX1; ++x) {
                        insideMax = Math.max(insideMax, coverage(x, centerY));
                    }
                    widths.push({
                        thickness,
                        edges: [
                            run(coverage, barX0 - 1, centerY, -1, 0),
                            run(coverage, barX1, centerY, 1, 0),
                            run(coverage, squareX0 - 1, centerY, -1, 0),
                            run(coverage, squareX1, centerY, 1, 0),
                            run(coverage, squareCenterX, squareY0 - 1, 0, -1),
                            run(coverage, squareCenterX, squareY1, 0, 1),
                        ],
                        insideMax,
                        farMax: Math.max(coverage(centerX - 30, centerY), coverage(squareCenterX, 5), coverage(5, 5)),
                    });
                    scene.dispose();
                }

                // A disc, whose curved edge needs antialiasing
                const thickness = 2;
                const radius = 50;
                const discScene = createScene();
                const disc = B.MeshBuilder.CreateDisc("disc", { radius, tessellation: 256 }, discScene);
                disc.position.set(centerX + 0.5 - width / 2, centerY + 0.5 - height / 2, 0);
                const discMaterial = new B.StandardMaterial("disc", discScene);
                discMaterial.disableLighting = true;
                discMaterial.backFaceCulling = false;
                disc.material = discMaterial;
                const discLayer = createLayer(discScene, thickness, false);
                discLayer.addSelection(disc);
                const discCoverage = await renderAndReadAsync(discScene, discLayer);
                let partialCount = 0;
                let fullCount = 0;
                let coverageSum = 0;
                for (let y = centerY - radius - 10; y <= centerY + radius + 10; ++y) {
                    for (let x = centerX - radius - 10; x <= centerX + radius + 10; ++x) {
                        const value = discCoverage(x, y);
                        coverageSum += value;
                        if (value === 1) {
                            ++fullCount;
                        } else if (value > 0) {
                            ++partialCount;
                        }
                    }
                }
                discScene.dispose();

                // A selected square with an unselected plane in front of its left half and an unselected plane behind its right
                // half. Both planes reach above and below the square, so the outline left of the square lies over the plane in front.
                const occlusionThickness = 4;
                const occlusionScene = createScene();
                const occludedSquare = createRectangle(occlusionScene, "square", centerX - 30, centerX + 30, centerY - 30, centerY + 30, 0, 0.9);
                createRectangle(occlusionScene, "front", centerX - 60, centerX, centerY - 60, centerY + 60, -1, 0.3);
                createRectangle(occlusionScene, "back", centerX, centerX + 60, centerY - 60, centerY + 60, 1, 0.15);
                const occlusionLayer = createLayer(occlusionScene, occlusionThickness, true);
                occlusionLayer.addSelection(occludedSquare);
                const occlusionCoverage = await renderAndReadAsync(occlusionScene, occlusionLayer);
                const occlusion = {
                    thickness: occlusionThickness,
                    occlusionStrength: occlusionLayer.occlusionStrength,
                    hiddenEdge: run(occlusionCoverage, centerX - 31, centerY, -1, 0),
                    visibleEdge: run(occlusionCoverage, centerX + 30, centerY, 1, 0),
                };
                occlusionScene.dispose();

                // Two selections: a square, and a smaller square in front of it whose left edge crosses the middle of the first
                const overlapThickness = 3;
                const overlapScene = createScene();
                const backSquare = createRectangle(overlapScene, "back", centerX - 40, centerX + 40, centerY - 40, centerY + 40, 0, 0.3);
                const frontSquare = createRectangle(overlapScene, "front", centerX, centerX + 80, centerY - 20, centerY + 20, -1, 0.9);
                const overlapLayer = createLayer(overlapScene, overlapThickness, true);
                overlapLayer.addSelection(backSquare);
                overlapLayer.addSelection(frontSquare);
                const overlapCoverage = await renderAndReadAsync(overlapScene, overlapLayer);
                const overlap = {
                    thickness: overlapThickness,
                    overBack: run(overlapCoverage, centerX - 1, centerY, -1, 0),
                    insideFront: run(overlapCoverage, centerX, centerY, 1, 0),
                };
                overlapScene.dispose();

                // Two parallel planes tilted about the x axis, the left one 0.005 nearer (in normalized depth) than the right one
                // at the same row, while the depth of each rises by 0.01 per row. The left one ends at the middle of the image.
                const slopedThickness = 2;
                const slopedScene = createScene();
                const tilt = Math.atan(0.01 * 19);
                const leftPlane = createRectangle(slopedScene, "left", centerX - 60, centerX, centerY - 40, centerY + 40, -0.005 * 19, 0.3);
                const rightPlane = createRectangle(slopedScene, "right", centerX - 20, centerX + 60, centerY - 40, centerY + 40, 0, 0.6);
                leftPlane.rotation.x = tilt;
                rightPlane.rotation.x = tilt;
                const slopedLayer = createLayer(slopedScene, slopedThickness, true);
                slopedLayer.addSelection(leftPlane);
                slopedLayer.addSelection(rightPlane);
                const slopedCoverage = await renderAndReadAsync(slopedScene, slopedLayer);
                const sloped = {
                    thickness: slopedThickness,
                    left: run(slopedCoverage, centerX - 1, centerY, -1, 0),
                    right: run(slopedCoverage, centerX, centerY, 1, 0),
                };
                slopedScene.dispose();

                // The same tilted planes, the one in front a square turned by 45 degrees within its plane, so its edges cross
                // the rows diagonally. Both are centered on the middle of the image. The row whose center is 20.5 rows from the
                // middle, above or below it whichever way readback rows run, crosses the square's right edge 19.1 pixels right
                // of centerX: 40 - 20.5 / cos(tilt).
                const diagonalScene = createScene();
                const diagonalBack = createRectangle(diagonalScene, "back", centerX - 80, centerX + 80, centerY - 60, centerY + 60, 0, 0.6);
                // Turned about its own normal, then tilted with the plane behind by its parent
                const diagonalTilt = new B.TransformNode("tilt", diagonalScene);
                diagonalTilt.position.set(centerX - width / 2, centerY - height / 2, -0.005 * 19);
                diagonalTilt.rotation.x = tilt;
                const diagonalFront = B.MeshBuilder.CreatePlane("front", { size: 40 * Math.SQRT2 }, diagonalScene);
                diagonalFront.parent = diagonalTilt;
                diagonalFront.rotation.z = Math.PI / 4;
                const diagonalMaterial = new B.StandardMaterial("front", diagonalScene);
                diagonalMaterial.disableLighting = true;
                diagonalMaterial.emissiveColor = new B.Color3(0, 0.3, 0);
                diagonalFront.material = diagonalMaterial;
                diagonalBack.rotation.x = tilt;
                const diagonalLayer = createLayer(diagonalScene, slopedThickness, true);
                diagonalLayer.occlusionStrength = 0;
                diagonalLayer.addSelection(diagonalBack);
                diagonalLayer.addSelection(diagonalFront);
                const diagonalCoverage = await renderAndReadAsync(diagonalScene, diagonalLayer);
                // On that row, pixel centerX + 20 is 1 pixel from the edge across it, over the plane behind. Pixel centerX + 17
                // and the ones left of it are inside the square, pixel centerX + 17 1.2 pixels from the edge across it, where an
                // outline of the plane behind 2 pixels wide would reach.
                const diagonalRow = centerY + 20;
                const slopedDiagonal = {
                    thickness: slopedThickness,
                    overBack: run(diagonalCoverage, centerX + 20, diagonalRow, 1, 0),
                    insideFront: run(diagonalCoverage, centerX + 17, diagonalRow, -1, 0),
                };
                diagonalScene.dispose();

                // With camera space depths, an orthographic camera whose range starts behind it: the square in front is at a more
                // negative camera space Z than the one behind it, so comparing magnitudes would put it behind
                const negativeScene = createScene();
                const negativeCamera = negativeScene.activeCamera!;
                negativeCamera.position.z = 0;
                negativeCamera.minZ = -10;
                negativeCamera.maxZ = 10;
                const negativeBack = createRectangle(negativeScene, "back", centerX - 40, centerX + 40, centerY - 40, centerY + 40, -2, 0.3);
                const negativeFront = createRectangle(negativeScene, "front", centerX, centerX + 80, centerY - 20, centerY + 20, -5, 0.9);
                const negativeLayer = createLayer(negativeScene, overlapThickness, true, 1, true);
                // The depth renderer does not store camera space Z, so leave occlusion out and keep the depth order
                negativeLayer.occlusionStrength = 0;
                negativeLayer.addSelection(negativeBack);
                negativeLayer.addSelection(negativeFront);
                const negativeCoverage = await renderAndReadAsync(negativeScene, negativeLayer);
                const negativeDepth = {
                    thickness: overlapThickness,
                    overBack: run(negativeCoverage, centerX - 1, centerY, -1, 0),
                    insideFront: run(negativeCoverage, centerX, centerY, 1, 0),
                };
                negativeScene.dispose();

                // One selection of two meshes: a strip 1 pixel wide at normalized depth 0.4 against a selection in front at 0.3,
                // and behind the strip a mesh at 0.8. The two meshes are not one surface, so the strip's depth must not be
                // extrapolated from the mesh behind it, which would put the boundary at 0.2, in front of the other selection.
                // Normalized depth is (z + 9) / 19 for this camera.
                const toZ = (depth: number) => depth * 19 - 9;
                const groupedScene = createScene();
                const rearFar = createRectangle(groupedScene, "rearFar", centerX - 40, centerX - 1, centerY - 30, centerY + 30, toZ(0.8), 0.3);
                const rearNear = createRectangle(groupedScene, "rearNear", centerX - 1, centerX, centerY - 30, centerY + 30, toZ(0.4), 0.3);
                const groupedFront = createRectangle(groupedScene, "front", centerX, centerX + 40, centerY - 30, centerY + 30, toZ(0.3), 0.9);
                const groupedLayer = createLayer(groupedScene, overlapThickness, true);
                groupedLayer.occlusionStrength = 0;
                groupedLayer.addSelection([rearFar, rearNear]);
                groupedLayer.addSelection(groupedFront);
                const groupedCoverage = await renderAndReadAsync(groupedScene, groupedLayer);
                const groupedDepths = {
                    thickness: overlapThickness,
                    overBack: run(groupedCoverage, centerX - 1, centerY, -1, 0),
                    insideFront: run(groupedCoverage, centerX, centerY, 1, 0),
                };
                groupedScene.dispose();

                // A visible selection, then 3 pixels of an unselected plane in front, then a selection hidden behind that plane
                const hiddenNeighborThickness = 6;
                const hiddenNeighborScene = createScene();
                const visibleSquare = createRectangle(hiddenNeighborScene, "visible", centerX - 60, centerX - 4, centerY - 30, centerY + 30, 0, 0.9);
                createRectangle(hiddenNeighborScene, "front", centerX - 4, centerX + 40, centerY - 60, centerY + 60, -1, 0.3);
                const hiddenSquare = createRectangle(hiddenNeighborScene, "hidden", centerX - 1, centerX + 30, centerY - 30, centerY + 30, 0, 0.9);
                const hiddenNeighborLayer = createLayer(hiddenNeighborScene, hiddenNeighborThickness, true);
                hiddenNeighborLayer.addSelection(visibleSquare);
                hiddenNeighborLayer.addSelection(hiddenSquare);
                const hiddenNeighborCoverage = await renderAndReadAsync(hiddenNeighborScene, hiddenNeighborLayer);
                const hiddenNeighbor = {
                    thickness: hiddenNeighborThickness,
                    occlusionStrength: hiddenNeighborLayer.occlusionStrength,
                    between: [0, 1, 2].map((i) => hiddenNeighborCoverage(centerX - 4 + i, centerY)),
                    hiddenEdge: run(hiddenNeighborCoverage, centerX + 30, centerY, 1, 0),
                };
                hiddenNeighborScene.dispose();

                // Depth occlusion disabled: the mask is drawn without depth testing, so the small square behind, added last,
                // covers the large square in front of it
                const unorderedThickness = 4;
                const unorderedScene = createScene();
                const largeSquare = createRectangle(unorderedScene, "large", centerX - 60, centerX + 60, centerY - 60, centerY + 60, -1, 0.3);
                const smallSquare = createRectangle(unorderedScene, "small", centerX - 20, centerX + 20, centerY - 20, centerY + 20, 1, 0.9);
                const unorderedLayer = createLayer(unorderedScene, unorderedThickness, false);
                unorderedLayer.addSelection(largeSquare);
                unorderedLayer.addSelection(smallSquare);
                const unorderedCoverage = await renderAndReadAsync(unorderedScene, unorderedLayer);
                const unordered = {
                    thickness: unorderedThickness,
                    left: run(unorderedCoverage, centerX - 21, centerY, -1, 0),
                    right: run(unorderedCoverage, centerX - 20, centerY, 1, 0),
                };
                unorderedScene.dispose();

                // Two identical discs at the same subpixel position, with 4 samples requested for the mask. The second disc is
                // selected after two selections off screen, so its id is 4 where the first one's is 1.
                const multisampleThickness = 2;
                const multisampleRadius = 30;
                const multisampleScene = createScene();
                const multisampleLayer = createLayer(multisampleScene, multisampleThickness, false, 4);
                const discCenters = [centerX - 80, centerX + 80];
                const multisampleMaterial = new B.StandardMaterial("disc", multisampleScene);
                multisampleMaterial.disableLighting = true;
                multisampleMaterial.backFaceCulling = false;
                const discs = discCenters.map((x, i) => {
                    const multisampleDisc = B.MeshBuilder.CreateDisc(`disc${i}`, { radius: multisampleRadius, tessellation: 256 }, multisampleScene);
                    multisampleDisc.position.set(x + 0.5 - width / 2, centerY + 0.5 - height / 2, 0);
                    multisampleDisc.material = multisampleMaterial;
                    return multisampleDisc;
                });
                multisampleLayer.addSelection(discs[0]);
                for (let i = 0; i < 2; ++i) {
                    const offscreen = createRectangle(multisampleScene, `offscreen${i}`, 0, 10, 0, 10, 0, 0);
                    offscreen.position.x = width * 4;
                    multisampleLayer.addSelection(offscreen);
                }
                multisampleLayer.addSelection(discs[1]);
                const multisampleCoverage = await renderAndReadAsync(multisampleScene, multisampleLayer);
                const coverageSums = discCenters.map((x) => {
                    let sum = 0;
                    for (let y = centerY - multisampleRadius - 6; y <= centerY + multisampleRadius + 6; ++y) {
                        for (let dx = -multisampleRadius - 6; dx <= multisampleRadius + 6; ++dx) {
                            sum += multisampleCoverage(x + dx, y);
                        }
                    }
                    return sum;
                });
                multisampleScene.dispose();

                return {
                    widths,
                    disc: { thickness, radius, partialCount, fullCount, coverageSum },
                    occlusion,
                    overlap,
                    sloped,
                    slopedDiagonal,
                    negativeDepth,
                    groupedDepths,
                    hiddenNeighbor,
                    unordered,
                    multisample: { thickness: multisampleThickness, radius: multisampleRadius, coverageSums },
                    gpuErrors,
                };
            },
            { widthThicknesses: WidthThicknesses, edgeRunLength: EdgeRunLength }
        );
    } finally {
        await page.evaluate(evaluateDisposeEngine);
    }
};

/** One 8-bit step of coverage, plus rounding. */
const CoverageTolerance = 1.5 / 255;

/**
 * Check that each outline is as wide as its thickness, has no gaps, stays outside the meshes, is antialiased along a
 * curved edge, and is dimmed where the selection is hidden.
 * @param results the values read back by renderSelectionOutlinesAsync
 */
export const expectSelectionOutlines = (results: SelectionOutlineResults) => {
    expect(results.gpuErrors).toEqual([]);

    for (const { thickness, edges, insideMax, farMax } of results.widths) {
        const label = `thickness ${thickness}`;
        // Positive control: the outline is drawn, and nothing is drawn away from the meshes
        expect(edges[0][0], `${label}: outline next to the bar`).toBeGreaterThan(1 - CoverageTolerance);
        expect(farMax, `${label}: coverage away from the meshes`).toBeLessThan(CoverageTolerance);
        // The outline lies outside the selection
        expect(insideMax, `${label}: coverage inside the meshes`).toBeLessThan(CoverageTolerance);
        for (let i = 0; i < edges.length; ++i) {
            const edge = edges[i];
            // Every pixel the outline covers completely comes first, then at most one partly covered pixel, then nothing:
            // pixel k from the edge is covered by min(1, max(0, thickness - k))
            for (let k = 0; k < edge.length; ++k) {
                const expected = Math.min(1, Math.max(0, thickness - k));
                expect(edge[k], `${label}, edge ${i}, pixel ${k} of [${edge.map((v) => v.toFixed(3)).join(", ")}]`).toBeCloseTo(expected, 1);
            }
            const measuredWidth = edge.reduce((sum, value) => sum + value, 0);
            expect(Math.abs(measuredWidth - thickness), `${label}, edge ${i}: measured width ${measuredWidth}`).toBeLessThanOrEqual(0.5);
        }
    }

    // Along a curved edge, pixels the outline only partly covers are blended, not thresholded to 0 or 1
    const { thickness, radius, partialCount, fullCount, coverageSum } = results.disc;
    const circumference = 2 * Math.PI * radius;
    expect(fullCount, "fully covered pixels around the disc").toBeGreaterThan(circumference);
    expect(partialCount, "partly covered pixels around the disc").toBeGreaterThan(circumference / 4);
    // The mean width of the outline (its area over its mean circumference) is its thickness
    const meanWidth = coverageSum / (2 * Math.PI * (radius + thickness / 2));
    expect(Math.abs(meanWidth - thickness), `mean outline width around the disc: ${meanWidth}`).toBeLessThanOrEqual(0.5);

    // Where the selection is hidden, the outline is dimmed by the occlusion strength; where it is visible, the outline is
    // drawn at full strength, even over an unselected mesh behind it
    const { occlusionStrength, hiddenEdge, visibleEdge } = results.occlusion;
    for (let k = 0; k < results.occlusion.thickness; ++k) {
        expect(hiddenEdge[k], `hidden outline, pixel ${k}`).toBeCloseTo(1 - occlusionStrength, 1);
        expect(visibleEdge[k], `visible outline, pixel ${k}`).toBeGreaterThan(1 - CoverageTolerance);
    }
    expect(hiddenEdge[results.occlusion.thickness + 1], "beyond the hidden outline").toBeLessThan(CoverageTolerance);
    expect(visibleEdge[results.occlusion.thickness + 1], "beyond the visible outline").toBeLessThan(CoverageTolerance);

    // Across the boundary between two tilted planes, only the nearer plane's outline is drawn, once: comparing depths at
    // different rows would let both planes claim it
    const expectRun = (edge: EdgeRun, width: number, label: string) => {
        for (let k = 0; k < 6; ++k) {
            expect(
                edge[k],
                `${label}, pixel ${k} of [${edge
                    .slice(0, 6)
                    .map((v) => v.toFixed(3))
                    .join(", ")}]`
            ).toBeCloseTo(Math.min(1, Math.max(0, width - k)), 1);
        }
    };
    expectRun(results.sloped.right, results.sloped.thickness, "outline of the nearer tilted plane over the farther one");
    expectRun(results.sloped.left, 0, "outline of the farther tilted plane over the nearer one");

    // The same across a diagonal boundary, where some of the texel pairs along it are stacked vertically: comparing their
    // depths without allowing for the slope lets the farther plane claim those
    const { overBack: diagonalOverBack, insideFront: diagonalInsideFront } = results.slopedDiagonal;
    expect(diagonalOverBack[0], "outline of the tilted square over the plane behind it").toBeGreaterThan(0.5);
    for (let k = 0; k < 8; ++k) {
        expect(
            diagonalInsideFront[k],
            `outline of the plane behind over the tilted square, pixel ${k} of [${diagonalInsideFront
                .slice(0, 8)
                .map((v) => v.toFixed(3))
                .join(", ")}]`
        ).toBeLessThan(CoverageTolerance);
    }

    // Camera space depths compare by sign: the square at Z = -5 is in front of the one at Z = -2
    for (let k = 0; k < results.negativeDepth.overBack.length; ++k) {
        expect(results.negativeDepth.overBack[k], `outline over the square behind, at negative depths, pixel ${k}`).toBeCloseTo(k < results.negativeDepth.thickness ? 1 : 0, 1);
        expect(results.negativeDepth.insideFront[k], `outline inside the square in front, at negative depths, pixel ${k}`).toBeLessThan(CoverageTolerance);
    }

    // A selection made of two meshes at different depths is not extrapolated across them: the selection in front owns the
    // boundary with it
    for (let k = 0; k < results.groupedDepths.overBack.length; ++k) {
        expect(results.groupedDepths.overBack[k], `outline over the grouped selection behind, pixel ${k}`).toBeCloseTo(k < results.groupedDepths.thickness ? 1 : 0, 1);
        expect(results.groupedDepths.insideFront[k], `outline inside the selection in front of the grouped one, pixel ${k}`).toBeLessThan(CoverageTolerance);
    }

    // Between a visible selection and a hidden one, the visible one's outline is drawn at full strength even where the hidden
    // one is nearer, and the hidden one's own outline is dimmed
    const { between, hiddenEdge: hiddenNeighborEdge } = results.hiddenNeighbor;
    between.forEach((value, i) => expect(value, `outline of the visible selection, pixel ${i} between the two selections`).toBeGreaterThan(1 - CoverageTolerance));
    for (let k = 0; k < results.hiddenNeighbor.thickness; ++k) {
        expect(hiddenNeighborEdge[k], `outline of the hidden selection, pixel ${k}`).toBeCloseTo(1 - results.hiddenNeighbor.occlusionStrength, 1);
    }

    // Without depth occlusion, the boundary between two selections is shared: half the thickness on each side
    expectRun(results.unordered.left, results.unordered.thickness / 2, "shared outline, outside the small square");
    expectRun(results.unordered.right, results.unordered.thickness / 2, "shared outline, inside the small square");

    // A multisampled mask would average the selection ids along the silhouettes, so the outline would depend on the id
    const [firstSum, secondSum] = results.multisample.coverageSums;
    const multisampleWidth = firstSum / (2 * Math.PI * (results.multisample.radius + results.multisample.thickness / 2));
    expect(Math.abs(multisampleWidth - results.multisample.thickness), `mean outline width around the first disc: ${multisampleWidth}`).toBeLessThanOrEqual(0.5);
    expect(Math.abs(secondSum - firstSum), `coverage around the two discs: ${firstSum} and ${secondSum}`).toBeLessThan(1);

    // Where one selection is in front of another, the front one's outline is drawn over the one behind, once
    const { overBack, insideFront } = results.overlap;
    for (let k = 0; k < overBack.length; ++k) {
        expect(overBack[k], `outline over the selection behind, pixel ${k}`).toBeCloseTo(k < results.overlap.thickness ? 1 : 0, 1);
        expect(insideFront[k], `outline inside the selection in front, pixel ${k}`).toBeLessThan(CoverageTolerance);
    }
};
