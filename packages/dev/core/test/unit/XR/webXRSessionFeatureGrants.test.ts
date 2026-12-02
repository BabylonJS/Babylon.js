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
