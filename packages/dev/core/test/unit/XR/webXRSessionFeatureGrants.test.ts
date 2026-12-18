/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Logger } from "core/Misc/logger";
import { type Observable } from "core/Misc/observable";
import { Vector3 } from "core/Maths/math.vector";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { WebXRFeatureName, WebXRFeaturesManager, type IWebXRFeature, type WebXRFeatureNameType } from "core/XR/webXRFeaturesManager";
import { WebXRAbstractFeature } from "core/XR/features/WebXRAbstractFeature";
import { RegisterWebXRAnchorSystem, type WebXRAnchorSystem } from "core/XR/features/WebXRAnchorSystem.pure";
import { type IWebXRHitResult, RegisterWebXRHitTest, type WebXRHitTest } from "core/XR/features/WebXRHitTest.pure";
import { RegisterWebXRFeaturePointSystem, WebXRFeaturePointSystem } from "core/XR/features/WebXRFeaturePointSystem.pure";
import { RegisterWebXRMeshDetector, WebXRMeshDetector } from "core/XR/features/WebXRMeshDetector.pure";
import { RegisterWebXRPlaneDetector, WebXRPlaneDetector } from "core/XR/features/WebXRPlaneDetector.pure";
import { WebXRBodyTracking } from "core/XR/features/WebXRBodyTracking.pure";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

class HandTrackingLikeFeature extends WebXRAbstractFeature {
    constructor(sessionManager: WebXRSessionManager) {
        super(sessionManager);
        this.xrNativeFeatureName = "hand-tracking";
    }

    protected _onXRFrame(): void {}
}

interface IRuntime {
    name: string;
    native: boolean;
    reportsEnabledFeatures: boolean;
}

interface IFeatureCase {
    name: string;
    featureName: string;
    create: (sessionManager: WebXRSessionManager) => WebXRAbstractFeature;
}

const Runtimes: IRuntime[] = [
    { name: "browser with enabledFeatures", native: false, reportsEnabledFeatures: true },
    { name: "browser without enabledFeatures (visionOS)", native: false, reportsEnabledFeatures: false },
    { name: "native without enabledFeatures", native: true, reportsEnabledFeatures: false },
    { name: "native with enabledFeatures", native: true, reportsEnabledFeatures: true },
];

/**
 * A feature that needs a grant, and the three features Babylon Native turns on mid-session.
 * Babylon Native lists the latter whenever the backend supports them (so mesh detection is missing on ARCore).
 */
const FeatureCases: IFeatureCase[] = [
    { name: "hand tracking", featureName: "hand-tracking", create: (sessionManager) => new HandTrackingLikeFeature(sessionManager) },
    { name: "feature points", featureName: "bjsfeature-points", create: (sessionManager) => new WebXRFeaturePointSystem(sessionManager) },
    { name: "mesh detection", featureName: "mesh-detection", create: (sessionManager) => new WebXRMeshDetector(sessionManager) },
    { name: "plane detection", featureName: "plane-detection", create: (sessionManager) => new WebXRPlaneDetector(sessionManager) },
];

const GrantWarning = (featureName: string) => `The feature ${featureName} needs to be enabled before starting the XR session`;
const NoListWarning = "session.enabledFeatures is not available";

describe("WebXR session feature grants", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let warn: MockInstance<typeof Logger.Warn>;
    let features: WebXRAbstractFeature[];

    function UseRuntime(runtime: IRuntime): void {
        Reflect.set(sessionManager, "_xrNavigator", { xr: { native: runtime.native } });
    }

    function StartSession(runtime: IRuntime, listedFeatures: string[]): void {
        const session: Record<string, unknown> = {};
        if (runtime.reportsEnabledFeatures) {
            session.enabledFeatures = ["viewer", "unbounded", ...listedFeatures];
        }
        if (runtime.native) {
            // Babylon Native sessions always expose these toggles, whatever the backend supports.
            session.trySetFeaturePointCloudEnabled = vi.fn(() => true);
            session.trySetMeshDetectorEnabled = vi.fn(() => true);
            session.updateWorldTrackingState = vi.fn();
        }
        sessionManager.session = session as unknown as XRSession;
        sessionManager.inXRSession = true;
        sessionManager.onXRSessionInit.notifyObservers(sessionManager.session);
    }

    function Track<T extends WebXRAbstractFeature>(feature: T): T {
        features.push(feature);
        return feature;
    }

    function WarningCount(fragment: string): number {
        return warn.mock.calls.filter(([message]) => String(message).includes(fragment)).length;
    }

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        features = [];
    });

    afterEach(() => {
        for (const feature of features) {
            feature.dispose();
        }
        warn.mockRestore();
        // the stub session cannot be ended
        sessionManager.inXRSession = false;
        scene.dispose();
        engine.dispose();
    });

    describe.each(Runtimes)("$name", (runtime) => {
        describe.each(FeatureCases)("$name", (featureCase) => {
            describe.each([true, false])("listed: %s", (listed) => {
                // The same rule everywhere: a session that reports enabledFeatures refuses a feature it doesn't list.
                const expectedAttach = listed || !runtime.reportsEnabledFeatures;

                it(`enabled before the session: attach returns ${expectedAttach}`, () => {
                    UseRuntime(runtime);
                    const feature = Track(featureCase.create(sessionManager));
                    StartSession(runtime, listed ? [featureCase.featureName] : []);

                    expect(feature.attach()).toBe(expectedAttach);
                    expect(feature.attached).toBe(expectedAttach);
                    expect(WarningCount(GrantWarning(featureCase.featureName))).toBe(0);
                    expect(WarningCount(NoListWarning)).toBe(runtime.reportsEnabledFeatures ? 0 : 1);
                });

                it(`enabled mid-session: ${expectedAttach ? "no grant warning" : "warns"}, attach returns ${expectedAttach}`, () => {
                    UseRuntime(runtime);
                    StartSession(runtime, listed ? [featureCase.featureName] : []);
                    const feature = Track(featureCase.create(sessionManager));

                    expect(WarningCount(GrantWarning(featureCase.featureName))).toBe(expectedAttach ? 0 : 1);
                    expect(feature.attach()).toBe(expectedAttach);
                    expect(feature.attached).toBe(expectedAttach);
                });
            });
        });

        // Some UAs deliver body data without listing "body-tracking", so the feature bypasses the grant check.
        // The bypass must not trip the "enabled too late" diagnostic: only constructing the feature mid-session may.
        describe.each([true, false])("body tracking, listed: %s", (listed) => {
            const lateWarnings = runtime.reportsEnabledFeatures && !listed ? 1 : 0;

            it("enabled before the session: attaches, keeps its descriptor, no grant warning", () => {
                UseRuntime(runtime);
                const feature = Track(new WebXRBodyTracking(sessionManager));
                StartSession(runtime, listed ? ["body-tracking"] : []);

                expect(feature.attach()).toBe(true);
                expect(feature.attached).toBe(true);
                expect(feature.xrNativeFeatureName).toBe("body-tracking");
                expect(WarningCount(GrantWarning("body-tracking"))).toBe(0);

                // nor when it is attached again in the same session
                expect(feature.detach()).toBe(true);
                expect(feature.attach()).toBe(true);
                expect(feature.xrNativeFeatureName).toBe("body-tracking");
                expect(WarningCount(GrantWarning("body-tracking"))).toBe(0);
            });

            it(`enabled mid-session: attaches, ${lateWarnings} grant warning(s), all from the constructor`, () => {
                UseRuntime(runtime);
                StartSession(runtime, listed ? ["body-tracking"] : []);
                const feature = Track(new WebXRBodyTracking(sessionManager));
                expect(WarningCount(GrantWarning("body-tracking"))).toBe(lateWarnings);

                expect(feature.attach()).toBe(true);
                expect(feature.detach()).toBe(true);
                expect(feature.attach()).toBe(true);
                expect(feature.xrNativeFeatureName).toBe("body-tracking");
                expect(WarningCount(GrantWarning("body-tracking"))).toBe(lateWarnings);
            });

            it("keeps its descriptor when an attach observer throws", () => {
                UseRuntime(runtime);
                const feature = Track(new WebXRBodyTracking(sessionManager));
                StartSession(runtime, listed ? ["body-tracking"] : []);
                feature.onFeatureAttachObservable.addOnce(() => {
                    throw new Error("attach observer");
                });

                expect(() => feature.attach()).toThrow("attach observer");
                // the features manager requests this name for the next session
                expect(feature.xrNativeFeatureName).toBe("body-tracking");
                expect(WarningCount(GrantWarning("body-tracking"))).toBe(0);
            });
        });
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// The same rule through the features manager, with the session created by the runtime from the features that were
// requested. An app may enable a feature only when it needs it (an anchor system when the user starts placing content).
// ---------------------------------------------------------------------------------------------------------------------

const AllFeatures = ["hit-test", "anchors", "plane-detection", "mesh-detection", "bjsfeature-points"];
const WithoutMeshDetection = ["hit-test", "anchors", "plane-detection", "bjsfeature-points"];

/** Features a Babylon Native session serves without a session-creation request. */
const NativeUsableWithoutRequest = ["hit-test", "anchors", "plane-detection", "mesh-detection", "bjsfeature-points"];

/** The WebXR rule: a feature is enabled when it was requested and the device supports it (consent is not modeled). */
function RequestedAndSupported(requested: string[], supported: string[]): string[] {
    return requested.filter((feature, index) => supported.includes(feature) && requested.indexOf(feature) === index);
}

/**
 * The rule a Babylon Native runtime has to follow for the browser check to be safe there: Native does not gate a feature
 * on the session request, so every feature the session can already serve is listed, requested or not.
 */
function UsableInSession(requested: string[], supported: string[]): string[] {
    return RequestedAndSupported([...requested, ...NativeUsableWithoutRequest], supported);
}

type EnableTime = "before the session" | "mid-session, requested by the app up front" | "mid-session, not requested";
const EnableTimes: EnableTime[] = ["before the session", "mid-session, requested by the app up front", "mid-session, not requested"];

interface ISessionRuntime {
    name: string;
    native: boolean;
    /** What the device or the native backend can serve. */
    supported: string[];
    /** Computes session.enabledFeatures. Undefined for a runtime that does not report it. */
    report?: (requested: string[], supported: string[]) => string[];
    /** Is the feature attached, per native feature name, in the order of EnableTimes. Hand-written: this is the contract. */
    attached: Record<string, [boolean, boolean, boolean]>;
}

const Always: [boolean, boolean, boolean] = [true, true, true];
const Never: [boolean, boolean, boolean] = [false, false, false];
const OnlyIfRequested: [boolean, boolean, boolean] = [true, true, false];

const SessionRuntimes: ISessionRuntime[] = [
    {
        // An ungranted feature stays off, whenever it is enabled.
        name: "browser",
        native: false,
        supported: ["hit-test", "anchors", "plane-detection"],
        report: RequestedAndSupported,
        attached: { "hit-test": OnlyIfRequested, anchors: OnlyIfRequested, "plane-detection": OnlyIfRequested, "mesh-detection": Never },
    },
    {
        name: "browser without enabledFeatures (visionOS)",
        native: false,
        supported: ["hit-test", "anchors", "plane-detection"],
        attached: { "hit-test": Always, anchors: Always, "plane-detection": Always, "mesh-detection": Always },
    },
    {
        // Today's Babylon Native: unchanged, including the mesh detector that attaches on ARCore and never gets a mesh.
        name: "native without enabledFeatures (ARCore)",
        native: true,
        supported: WithoutMeshDetection,
        attached: { "hit-test": Always, anchors: Always, "plane-detection": Always, "mesh-detection": Always, "bjsfeature-points": Always },
    },
    {
        name: "native listing what the session can serve (ARKit with scene reconstruction)",
        native: true,
        supported: AllFeatures,
        report: UsableInSession,
        attached: { "hit-test": Always, anchors: Always, "plane-detection": Always, "mesh-detection": Always, "bjsfeature-points": Always },
    },
    {
        name: "native listing what the session can serve (ARCore)",
        native: true,
        supported: WithoutMeshDetection,
        report: UsableInSession,
        attached: { "hit-test": Always, anchors: Always, "plane-detection": Always, "mesh-detection": Never, "bjsfeature-points": Always },
    },
    {
        // The list is authoritative: a runtime that leaves out a feature it could serve turns late attachment off.
        name: "native listing only requested features (ARCore)",
        native: true,
        supported: WithoutMeshDetection,
        report: RequestedAndSupported,
        attached: {
            "hit-test": OnlyIfRequested,
            anchors: OnlyIfRequested,
            "plane-detection": OnlyIfRequested,
            "mesh-detection": Never,
            "bjsfeature-points": OnlyIfRequested,
        },
    },
];

interface IManagedFeature {
    nativeName: string;
    name: WebXRFeatureNameType;
    options?: object;
    /** The observable that fires when the feature turns frame data into results. */
    results: (feature: IWebXRFeature) => Observable<any>;
    /** Asks the feature for a result, when it only produces them on request. */
    request?: (feature: IWebXRFeature) => void;
}

// The promise stays pending while the anchor system is off, as it does for an anchor queued before a session.
const QueueAnchor = (feature: IWebXRFeature) => void (feature as WebXRAnchorSystem).addAnchorAtPositionAndRotationAsync(Vector3.Zero());

const ManagedFeatures: IManagedFeature[] = [
    { nativeName: "hit-test", name: WebXRFeatureName.HIT_TEST, options: { useReferenceSpace: true }, results: (feature: any) => feature.onHitTestResultObservable },
    { nativeName: "anchors", name: WebXRFeatureName.ANCHOR_SYSTEM, results: (feature: any) => feature.onAnchorAddedObservable, request: QueueAnchor },
    { nativeName: "plane-detection", name: WebXRFeatureName.PLANE_DETECTION, results: (feature: any) => feature.onPlaneAddedObservable },
    { nativeName: "mesh-detection", name: WebXRFeatureName.MESH_DETECTION, results: (feature: any) => feature.onMeshAddedObservable },
    { nativeName: "bjsfeature-points", name: WebXRFeatureName.FEATURE_POINTS, results: (feature: any) => feature.onFeaturePointsAddedObservable },
];

// The hit a device that serves hit tests reports: 1, 2, 3 in WebXR's right-handed space.
const HitTestPose = {
    transform: {
        position: { x: 1, y: 2, z: 3, w: 1 },
        orientation: { x: 0, y: 0, z: 0, w: 1 },
        matrix: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]),
    },
};
const HitTestResult = { getPose: () => HitTestPose } as unknown as XRHitTestResult;

const SessionCases = SessionRuntimes.flatMap((runtime) =>
    ManagedFeatures.filter((feature) => runtime.attached[feature.nativeName]).flatMap((feature) =>
        EnableTimes.map((when, index) => ({ runtime, feature, when, attached: runtime.attached[feature.nativeName][index] }))
    )
);

describe("WebXR session feature grants through the features manager", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let featuresManager: WebXRFeaturesManager;
    let warn: MockInstance<typeof Logger.Warn>;
    let requestedFeatures: string[][];
    let endSession: () => void;
    let trackedAnchors: Set<unknown>;
    let createAnchor: MockInstance<() => Promise<unknown>>;

    function WarningCount(fragment: string): number {
        return warn.mock.calls.filter(([message]) => String(message).includes(fragment)).length;
    }

    function UseRuntime(runtime: ISessionRuntime): void {
        const requestSession = async (_mode: XRSessionMode, init: XRSessionInit) => {
            const requested = [...(init.requiredFeatures ?? []), ...(init.optionalFeatures ?? [])] as string[];
            requestedFeatures.push(requested);
            const session: Record<string, unknown> = {
                addEventListener: (type: string, listener: () => void) => {
                    if (type === "end") {
                        endSession = listener;
                    }
                },
                end: async () => endSession(),
                requestHitTestSource: vi.fn(async () => ({ cancel: () => {} })),
            };
            if (runtime.report) {
                // Babylon Native freezes the array
                session.enabledFeatures = Object.freeze(runtime.report(requested, runtime.supported));
            }
            if (runtime.native) {
                // Babylon Native sessions always expose these toggles; they fail on a backend without the feature.
                session.trySetFeaturePointCloudEnabled = vi.fn(() => runtime.supported.includes("bjsfeature-points"));
                session.trySetMeshDetectorEnabled = vi.fn(() => runtime.supported.includes("mesh-detection"));
                session.updateWorldTrackingState = vi.fn();
            }
            return session;
        };
        Reflect.set(sessionManager, "_xrNavigator", { xr: { native: runtime.native, requestSession } });
    }

    /**
     * Enters a session the way WebXRExperienceHelper.enterXRAsync does.
     * @param appRequested features the app lists itself in the session creation options
     */
    async function EnterSessionAsync(appRequested: string[] = []): Promise<void> {
        const init = await featuresManager._extendXRSessionInitObject({ optionalFeatures: [...appRequested] });
        await sessionManager.initializeSessionAsync("immersive-ar", init);
        sessionManager.referenceSpace = {} as XRReferenceSpace;
    }

    function Enable(runtime: ISessionRuntime, feature: IManagedFeature, attachIfPossible = true): IWebXRFeature {
        // Native apps use the default (required); browsers reject a session whose required feature is unsupported.
        return featuresManager.enableFeature(feature.name, "latest", feature.options ?? {}, attachIfPossible, runtime.native) as IWebXRFeature;
    }

    /**
     * Runs XR frames that carry what the device supports.
     * @param runtime the runtime that produces the frames
     */
    async function RunFramesAsync(runtime: ISessionRuntime): Promise<void> {
        const supports = (name: string) => runtime.supported.includes(name);
        const frame = {
            session: sessionManager.session,
            getPose: () => null,
            // a device that serves hit tests reports one hit, at a known pose
            getHitTestResults: () => (supports("hit-test") ? [HitTestResult] : []),
            createAnchor,
            trackedAnchors,
            detectedPlanes: supports("plane-detection") ? new Set([{ polygon: [], planeSpace: {}, lastChangedTime: 0 }]) : undefined,
            detectedMeshes: supports("mesh-detection") ? new Set([{ positions: new Float32Array(9), indices: new Uint32Array(3), meshSpace: {}, lastChangedTime: 0 }]) : undefined,
            featurePointCloud: supports("bjsfeature-points") ? [0, 0, 0, 1, 0] : undefined,
        } as unknown as XRFrame;
        for (let i = 0; i < 3; i++) {
            // hit test sources and anchors are created asynchronously
            await new Promise((resolve) => setTimeout(resolve, 0));
            sessionManager.onXRFrameObservable.notifyObservers(frame);
        }
    }

    /**
     * Runs XR frames and counts the results the feature reports.
     * @param runtime the runtime that produces the frames
     * @param feature the feature under test
     * @param implementation the enabled feature
     * @returns the number of result notifications
     */
    async function CountResultsAsync(runtime: ISessionRuntime, feature: IManagedFeature, implementation: IWebXRFeature): Promise<number> {
        let results = 0;
        const observable = feature.results(implementation);
        // a notification that carries no result (a hit test without a hit) is not a result
        const observer = observable.add((payload: unknown) => {
            if (!Array.isArray(payload) || payload.length > 0) {
                results++;
            }
        });
        feature.request?.(implementation);
        await RunFramesAsync(runtime);
        observable.remove(observer);
        return results;
    }

    beforeAll(() => {
        RegisterWebXRHitTest();
        RegisterWebXRAnchorSystem();
        RegisterWebXRPlaneDetector();
        RegisterWebXRMeshDetector();
        RegisterWebXRFeaturePointSystem();
        vi.stubGlobal("XRPlane", class {});
        vi.stubGlobal("XRMesh", class {});
        vi.stubGlobal("XRRay", class {});
        vi.stubGlobal("XRRigidTransform", class {});
    });

    afterAll(() => {
        vi.unstubAllGlobals();
    });

    beforeEach(() => {
        engine = new NullEngine({
            renderHeight: 256,
            renderWidth: 256,
            textureSize: 256,
            deterministicLockstep: false,
            lockstepMaxSteps: 1,
        });
        scene = new Scene(engine);
        sessionManager = new WebXRSessionManager(scene);
        featuresManager = new WebXRFeaturesManager(sessionManager);
        warn = vi.spyOn(Logger, "Warn").mockImplementation(() => {});
        requestedFeatures = [];
        endSession = () => {};
        trackedAnchors = new Set();
        createAnchor = vi.fn(async () => {
            const anchor = { anchorSpace: {}, delete: () => {} };
            trackedAnchors.add(anchor);
            return anchor;
        });
    });

    afterEach(() => {
        featuresManager.dispose();
        if (sessionManager.inXRSession) {
            endSession();
        }
        warn.mockRestore();
        scene.dispose();
        engine.dispose();
    });

    // Loops rather than it.each, which truncates the names.
    for (const { runtime, feature, when, attached } of SessionCases) {
        it(`${runtime.name}: ${feature.nativeName} enabled ${when}: attached ${attached}`, async () => {
            UseRuntime(runtime);
            let implementation: IWebXRFeature;
            if (when === "before the session") {
                implementation = Enable(runtime, feature);
                await EnterSessionAsync();
            } else {
                await EnterSessionAsync(when === "mid-session, requested by the app up front" ? [feature.nativeName] : []);
                implementation = Enable(runtime, feature);
            }

            // the manager requests a feature that is enabled when the session is created, and only then
            expect(requestedFeatures[0].includes(feature.nativeName)).toBe(when !== "mid-session, not requested");
            expect(implementation.attached).toBe(attached);
            expect(sessionManager.onXRFrameObservable.hasObservers()).toBe(attached);
            // warns when a session that reports the list is missing a feature enabled mid-session, and never otherwise
            expect(WarningCount(GrantWarning(feature.nativeName))).toBe(when !== "before the session" && !!runtime.report && !attached ? 1 : 0);
            expect(WarningCount(`Feature ${feature.name} failed to attach`)).toBe(attached ? 0 : 1);

            // An attached feature delivers what the device serves. A feature that is off does no per-frame work.
            const results = await CountResultsAsync(runtime, feature, implementation);
            expect(results > 0).toBe(attached && runtime.supported.includes(feature.nativeName));
            // a session that reports the list never leaves a feature attached that it cannot serve
            expect(!!runtime.report && attached && results === 0).toBe(false);
        });
    }

    for (const runtime of SessionRuntimes) {
        const feature = ManagedFeatures[0];
        const attachedLate = runtime.attached[feature.nativeName][2];
        const served = attachedLate && runtime.supported.includes(feature.nativeName);

        it(`${runtime.name}: a hit test enabled mid-session ${served ? "reports the device's hit at its pose" : "reports no hit"}`, async () => {
            UseRuntime(runtime);
            await EnterSessionAsync();
            const hitTest = Enable(runtime, feature) as WebXRHitTest;
            hitTest.autoCloneTransformation = true;
            const notifications: IWebXRHitResult[][] = [];
            hitTest.onHitTestResultObservable.add((results) => notifications.push(results));

            await RunFramesAsync(runtime);

            const hits = notifications.flat();
            expect(hits.length > 0).toBe(served);
            for (const hit of hits) {
                // the scene is left-handed: z is mirrored
                expect(hit.position.asArray()).toEqual([1, 2, -3]);
                expect(hit.transformationMatrix.getTranslation().asArray()).toEqual([1, 2, -3]);
                expect(hit.xrHitResult).toBe(HitTestResult);
                expect(hit.isTransient).toBe(false);
            }
        });
    }

    for (const runtime of SessionRuntimes) {
        describe(`${runtime.name}: an anchor system enabled when the user starts placing content`, () => {
            const feature = ManagedFeatures[1];
            const [attachedWhenRequested, , attachedLate] = runtime.attached[feature.nativeName];

            it(`${attachedLate ? "creates the queued anchor" : "stays off and creates nothing"}`, async () => {
                UseRuntime(runtime);
                await EnterSessionAsync();
                const anchorSystem = Enable(runtime, feature) as WebXRAnchorSystem;
                let anchor: unknown;
                anchorSystem.addAnchorAtPositionAndRotationAsync(Vector3.Zero()).then((created) => (anchor = created));

                await RunFramesAsync(runtime);

                expect(createAnchor).toHaveBeenCalledTimes(attachedLate ? 1 : 0);
                expect(anchor !== undefined).toBe(attachedLate);
                expect(anchorSystem.anchors.length).toBe(attachedLate ? 1 : 0);
            });

            // The outcome of a late attachment does not depend on how the app gets there.
            it.each([
                { name: "detached and attached again", run: () => (featuresManager.detachFeature(feature.name), featuresManager.attachFeature(feature.name)) },
                { name: "attached with force", run: () => void (featuresManager.getEnabledFeature(feature.name) as WebXRAbstractFeature).attach(true) },
                { name: "enabled again", run: () => void Enable(runtime, feature) },
                { name: "disabled and enabled again", run: () => (featuresManager.disableFeature(feature.name), void Enable(runtime, feature)) },
            ])(`$name mid-session: attached ${attachedLate}`, async ({ run }) => {
                UseRuntime(runtime);
                await EnterSessionAsync();
                Enable(runtime, feature);

                run();

                const implementation = featuresManager.getEnabledFeature(feature.name);
                expect(implementation.attached).toBe(attachedLate);
                expect(await CountResultsAsync(runtime, feature, implementation)).toBe(attachedLate ? 1 : 0);
            });

            it(`enabled without attaching, then attached by the app mid-session: attached ${attachedLate}`, async () => {
                UseRuntime(runtime);
                await EnterSessionAsync();
                const implementation = Enable(runtime, feature, false);
                expect(implementation.attached).toBe(false);

                featuresManager.attachFeature(feature.name);

                expect(implementation.attached).toBe(attachedLate);
                expect(await CountResultsAsync(runtime, feature, implementation)).toBe(attachedLate ? 1 : 0);
            });

            it(`is requested for the next session, where it is attached: ${attachedWhenRequested}`, async () => {
                UseRuntime(runtime);
                await EnterSessionAsync();
                const implementation = Enable(runtime, feature);
                expect(implementation.attached).toBe(attachedLate);

                endSession();
                expect(implementation.attached).toBe(false);
                expect(sessionManager.onXRFrameObservable.hasObservers()).toBe(false);
                await EnterSessionAsync();

                expect(requestedFeatures[0]).not.toContain("anchors");
                expect(requestedFeatures[1]).toContain("anchors");
                expect(implementation.attached).toBe(attachedWhenRequested);
                expect(await CountResultsAsync(runtime, feature, implementation)).toBe(attachedWhenRequested ? 1 : 0);
            });
        });
    }
});
