/**
 * @vitest-environment jsdom
 */

import { NullEngine } from "core/Engines/nullEngine";
import { Scene } from "core/scene";
import { Logger } from "core/Misc/logger";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { WebXRAbstractFeature } from "core/XR/features/WebXRAbstractFeature";
import { WebXRFeaturePointSystem } from "core/XR/features/WebXRFeaturePointSystem.pure";
import { WebXRMeshDetector } from "core/XR/features/WebXRMeshDetector.pure";
import { WebXRPlaneDetector } from "core/XR/features/WebXRPlaneDetector.pure";
import { WebXRBodyTracking } from "core/XR/features/WebXRBodyTracking.pure";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

class GrantedFeature extends WebXRAbstractFeature {
    protected _onXRFrame(): void {}
}

type NativeToggle = "trySetFeaturePointCloudEnabled" | "trySetMeshDetectorEnabled" | "updateWorldTrackingState";

interface IRuntime {
    name: string;
    native: boolean;
    reportsEnabledFeatures: boolean;
}

interface IFeatureCase {
    name: string;
    featureName: string;
    granted: boolean;
    /** The native toggle the session exposes, for features Babylon Native enables on demand */
    toggle?: NativeToggle;
    create: (sessionManager: WebXRSessionManager) => WebXRAbstractFeature;
}

const Runtimes: IRuntime[] = [
    { name: "browser with enabledFeatures", native: false, reportsEnabledFeatures: true },
    { name: "browser without enabledFeatures (visionOS)", native: false, reportsEnabledFeatures: false },
    { name: "native without enabledFeatures", native: true, reportsEnabledFeatures: false },
    { name: "native with enabledFeatures", native: true, reportsEnabledFeatures: true },
];

function CreateGrantedFeature(sessionManager: WebXRSessionManager): WebXRAbstractFeature {
    const feature = new GrantedFeature(sessionManager);
    feature.xrNativeFeatureName = "hand-tracking";
    return feature;
}

const FeatureCases: IFeatureCase[] = [
    { name: "granted feature", featureName: "hand-tracking", granted: true, create: CreateGrantedFeature },
    { name: "feature that was not granted", featureName: "hand-tracking", granted: false, create: CreateGrantedFeature },
    {
        name: "feature points with the native toggle",
        featureName: "bjsfeature-points",
        granted: false,
        toggle: "trySetFeaturePointCloudEnabled",
        create: (sessionManager) => new WebXRFeaturePointSystem(sessionManager),
    },
    {
        name: "feature points without the native toggle",
        featureName: "bjsfeature-points",
        granted: false,
        create: (sessionManager) => new WebXRFeaturePointSystem(sessionManager),
    },
    {
        name: "mesh detection with the native toggle",
        featureName: "mesh-detection",
        granted: false,
        toggle: "trySetMeshDetectorEnabled",
        create: (sessionManager) => new WebXRMeshDetector(sessionManager),
    },
    {
        name: "mesh detection without the native toggle",
        featureName: "mesh-detection",
        granted: false,
        create: (sessionManager) => new WebXRMeshDetector(sessionManager),
    },
    {
        name: "plane detection with the native toggle",
        featureName: "plane-detection",
        granted: false,
        toggle: "updateWorldTrackingState",
        create: (sessionManager) => new WebXRPlaneDetector(sessionManager),
    },
    {
        name: "plane detection without the native toggle",
        featureName: "plane-detection",
        granted: false,
        create: (sessionManager) => new WebXRPlaneDetector(sessionManager),
    },
];

/**
 * The contract: a session that reports enabledFeatures refuses a feature it did not grant,
 * unless Babylon Native can enable that feature on demand.
 * @returns true if the feature needs a grant it does not have
 */
function NeedsMissingGrant(runtime: IRuntime, featureCase: IFeatureCase): boolean {
    return runtime.reportsEnabledFeatures && !featureCase.granted && !(runtime.native && featureCase.toggle !== undefined);
}

describe("WebXR session feature grants", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let warn: MockInstance<typeof Logger.Warn>;
    let features: WebXRAbstractFeature[];

    function UseRuntime(runtime: IRuntime): void {
        Reflect.set(sessionManager, "_xrNavigator", { xr: { native: runtime.native } });
    }

    function StartSession(runtime: IRuntime, grantedFeatures: string[], toggle?: NativeToggle): void {
        const session: Record<string, unknown> = {};
        if (runtime.reportsEnabledFeatures) {
            session.enabledFeatures = ["viewer", "local", ...grantedFeatures];
        }
        if (toggle) {
            session[toggle] = vi.fn(() => true);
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

    const GrantWarning = (featureName: string) => `The feature ${featureName} needs to be enabled before starting the XR session`;
    const NoListWarning = "session.enabledFeatures is not available";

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
            const expectedAttach = !NeedsMissingGrant(runtime, featureCase);

            it(`enabled before the session: attach returns ${expectedAttach}`, () => {
                UseRuntime(runtime);
                const feature = Track(featureCase.create(sessionManager));
                StartSession(runtime, featureCase.granted ? [featureCase.featureName] : [], featureCase.toggle);

                expect(feature.attach()).toBe(expectedAttach);
                expect(feature.attached).toBe(expectedAttach);
                expect(WarningCount(GrantWarning(featureCase.featureName))).toBe(0);
                expect(WarningCount(NoListWarning)).toBe(runtime.reportsEnabledFeatures ? 0 : 1);
            });

            it(`enabled mid-session: ${expectedAttach ? "no grant warning" : "warns"}, attach returns ${expectedAttach}`, () => {
                UseRuntime(runtime);
                StartSession(runtime, featureCase.granted ? [featureCase.featureName] : [], featureCase.toggle);
                const feature = Track(featureCase.create(sessionManager));

                expect(WarningCount(GrantWarning(featureCase.featureName))).toBe(expectedAttach ? 0 : 1);
                expect(feature.attach()).toBe(expectedAttach);
                expect(feature.attached).toBe(expectedAttach);
            });
        });

        it("body tracking still attaches without a body-tracking grant", () => {
            UseRuntime(runtime);
            const feature = Track(new WebXRBodyTracking(sessionManager));
            StartSession(runtime, []);

            expect(feature.attach()).toBe(true);
            expect(feature.attached).toBe(true);
            expect(feature.xrNativeFeatureName).toBe("body-tracking");
            // Restoring the name in session warns exactly like the browser does when the list lacks body-tracking.
            expect(WarningCount(GrantWarning("body-tracking"))).toBe(runtime.reportsEnabledFeatures ? 1 : 0);
        });
    });
});
