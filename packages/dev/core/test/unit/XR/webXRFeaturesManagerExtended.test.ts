/**
 * @vitest-environment happy-dom
 */

import { NullEngine } from "core/Engines";
import { Scene } from "core/scene";
import { WebXRSessionManager } from "core/XR/webXRSessionManager";
import { WebXRAbstractFeature } from "core/XR/features/WebXRAbstractFeature";
import { WebXRFeaturesManager, WebXRFeatureName, type IWebXRFeature, type WebXRFeatureConstructor } from "core/XR/webXRFeaturesManager";
import { Observable } from "core/Misc/observable";
import { Logger } from "core/Misc/logger";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

let featureCounter = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let savedAvailableFeatures: Record<string, any>;

/**
 * Returns a unique feature name for each call to avoid static registry pollution between tests.
 */
function uniqueFeatureName(): string {
    return `test-feature-${++featureCounter}` as any;
}

/**
 * A minimal mock feature for testing the features manager without depending on real XR features.
 */
function createMockFeature(overrides: Partial<IWebXRFeature> = {}): IWebXRFeature {
    const feature: IWebXRFeature = {
        attached: false,
        disableAutoAttach: false,
        isDisposed: false,
        onFeatureAttachObservable: new Observable<IWebXRFeature>(),
        onFeatureDetachObservable: new Observable<IWebXRFeature>(),
        attach: vi.fn(() => {
            feature.attached = true;
            return true;
        }),
        detach: vi.fn(() => {
            feature.attached = false;
            return true;
        }),
        isCompatible: vi.fn(() => true),
        dispose: vi.fn(() => {
            feature.isDisposed = true;
        }),
        ...overrides,
    };
    return feature;
}

/**
 * Creates a feature constructor compatible with FeaturesManager.AddWebXRFeature
 */
function createMockFeatureConstructor(feature: IWebXRFeature): WebXRFeatureConstructor {
    return (_xrSessionManager: WebXRSessionManager, _options?: any) => {
        return () => feature;
    };
}

class TestIntentionallyDisabledFeature extends WebXRAbstractFeature {
    constructor(
        sessionManager: WebXRSessionManager,
        private readonly _warning: string
    ) {
        super(sessionManager);
    }

    public override isCompatible(): boolean {
        return this._disableAutoAttach(this._warning);
    }

    protected override _onXRFrame(): void {}
}

describe("WebXRFeaturesManager – extended", () => {
    let engine: NullEngine;
    let scene: Scene;
    let sessionManager: WebXRSessionManager;
    let featuresManager: WebXRFeaturesManager;

    beforeEach(() => {
        savedAvailableFeatures = Object.assign(Object.create(null), (WebXRFeaturesManager as any)._AvailableFeatures);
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
    });

    afterEach(() => {
        featuresManager.dispose();
        scene.dispose();
        engine.dispose();
        (WebXRFeaturesManager as any)._AvailableFeatures = Object.assign(Object.create(null), savedAvailableFeatures);
    });

    /** Three attached features; each detach may throw, and the first one's may first disable the second feature. */
    function enableThreeFeatures(throws: boolean[], firstDisablesSecond: boolean) {
        const errors = throws.map((_, index) => new Error(`detach ${index} failed`));
        const names: any[] = [];
        const features = throws.map((throwing, index) => {
            const name = uniqueFeatureName() as any;
            names.push(name);
            const feature = createMockFeature();
            feature.detach = vi.fn(() => {
                if (!feature.attached) {
                    return false;
                }
                feature.attached = false;
                if (index === 0 && firstDisablesSecond) {
                    // e.g. an application observer of what the detach delivers disables another feature
                    featuresManager.disableFeature(names[1]);
                }
                if (throwing) {
                    // e.g. an application observer of a pointer up that the detach delivers
                    throw errors[index];
                }
                return true;
            });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(feature), 1, true);
            featuresManager.enableFeature(name, 1);
            feature.attached = true;
            return feature;
        });
        return { errors, features, names };
    }

    describe("static feature registration", () => {
        it("AddWebXRFeature registers a feature that can be retrieved", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            const available = WebXRFeaturesManager.GetAvailableFeatures();
            expect(available).toContain(name);
        });

        it("registers feature names without modifying object prototypes", () => {
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature("__proto__", createMockFeatureConstructor(mockFeature), 1, true);

            expect(WebXRFeaturesManager.GetAvailableFeatures()).toContain("__proto__");
            expect((Object.prototype as any).latest).toBeUndefined();
        });

        it("GetLatestVersionOfFeature returns the highest version", () => {
            const name = uniqueFeatureName() as any;
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(createMockFeature()), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(createMockFeature()), 2, false);

            expect(WebXRFeaturesManager.GetLatestVersionOfFeature(name)).toBe(2);
        });

        it("GetStableVersionOfFeature returns the stable version", () => {
            const name = uniqueFeatureName() as any;
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(createMockFeature()), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(createMockFeature()), 2, false);

            expect(WebXRFeaturesManager.GetStableVersionOfFeature(name)).toBe(1);
        });

        it("GetLatestVersionOfFeature returns -1 for unknown features", () => {
            expect(WebXRFeaturesManager.GetLatestVersionOfFeature("nonexistent-feature-unique")).toBe(-1);
        });

        it("GetStableVersionOfFeature returns -1 for unknown features", () => {
            expect(WebXRFeaturesManager.GetStableVersionOfFeature("nonexistent-feature-unique")).toBe(-1);
        });

        it("GetAvailableVersions returns registered versions", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 2, false);

            const versions = WebXRFeaturesManager.GetAvailableVersions(name);
            expect(versions).toContain("1");
            expect(versions).toContain("2");
        });

        it("ConstructFeature throws for unknown feature version", () => {
            const name = uniqueFeatureName() as any;
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(createMockFeature()), 1, true);

            // Version 99 doesn't exist
            expect(() => WebXRFeaturesManager.ConstructFeature(name, 99, sessionManager)).toThrow("feature not found");
        });

        it("ConstructFeature returns a factory function", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            const factory = WebXRFeaturesManager.ConstructFeature(name, 1, sessionManager);
            expect(typeof factory).toBe("function");

            const constructed = factory();
            expect(constructed).toBe(mockFeature);
        });
    });

    describe("enableFeature", () => {
        it("enables a registered feature and adds it to enabled list", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            const result = featuresManager.enableFeature(name, 1);

            expect(result).toBeDefined();
            expect(featuresManager.getEnabledFeatures()).toContain(name);
        });

        it("throws for an unregistered feature", () => {
            expect(() => featuresManager.enableFeature("nonexistent-feature-xyz" as any)).toThrow();
        });

        it("throws for an invalid version string", () => {
            const name = uniqueFeatureName() as any;
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(createMockFeature()), 1, true);

            expect(() => featuresManager.enableFeature(name, "")).toThrow();
        });

        it("uses latest version when 'latest' is specified", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature1 = createMockFeature();
            const mockFeature2 = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature1), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature2), 2, false);

            const result = featuresManager.enableFeature(name, "latest");
            expect(result).toBe(mockFeature2);
        });

        it("uses stable version when 'stable' is specified", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature1 = createMockFeature();
            const mockFeature2 = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature1), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature2), 2, false);

            const result = featuresManager.enableFeature(name, "stable");
            expect(result).toBe(mockFeature1);
        });

        it("re-enabling a feature disposes the old one and creates a new one", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature1 = createMockFeature();
            const mockFeature2 = createMockFeature();

            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature1), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature2), 2, false);

            featuresManager.enableFeature(name, 1);
            expect(featuresManager.getEnabledFeatures()).toContain(name);

            // Re-enable with version 2
            featuresManager.enableFeature(name, 2);

            // Old one should have been disposed
            expect(mockFeature1.dispose).toHaveBeenCalled();
            // New one is now enabled
            expect(featuresManager.getEnabledFeature(name)).toBe(mockFeature2);
        });

        it("throws when enabling incompatible required feature", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ isCompatible: vi.fn(() => false) });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            expect(() => featuresManager.enableFeature(name, 1, undefined, true, true)).toThrow("required feature not compatible");
        });

        it("returns feature without throwing when incompatible optional feature", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ isCompatible: vi.fn(() => false) });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const result = featuresManager.enableFeature(name, 1, undefined, true, false);
            expect(result).toBeDefined();
            // It should NOT be in the enabled features list since it's incompatible
            expect(featuresManager.getEnabledFeatures()).not.toContain(name);
            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(`Feature ${name} not compatible with the current environment/browser and was not enabled.`);
            warnSpy.mockRestore();
        });

        it("does not duplicate the warning from an intentionally disabled incompatible optional feature", () => {
            const name = uniqueFeatureName() as any;
            const warning = "The feature was disabled because a runtime capability is unavailable.";
            const feature = new TestIntentionallyDisabledFeature(sessionManager, warning);
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(feature), 1, true);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const result = featuresManager.enableFeature(name, 1, undefined, true, false);

            expect(result).toBe(feature);
            expect(featuresManager.getEnabledFeatures()).not.toContain(name);
            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(warning);
            warnSpy.mockRestore();
        });

        it("warns generically when an incompatible optional feature silently disables auto-attach during compatibility", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            mockFeature.isCompatible = vi.fn(() => {
                mockFeature.disableAutoAttach = true;
                return false;
            });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const result = featuresManager.enableFeature(name, 1, undefined, true, false);

            expect(result).toBe(mockFeature);
            expect(featuresManager.getEnabledFeatures()).not.toContain(name);
            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(`Feature ${name} not compatible with the current environment/browser and was not enabled.`);
            warnSpy.mockRestore();
        });

        it("warns generically when an incompatible optional feature was already marked disableAutoAttach", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ disableAutoAttach: true, isCompatible: vi.fn(() => false) });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            const result = featuresManager.enableFeature(name, 1, undefined, true, false);

            expect(result).toBe(mockFeature);
            expect(featuresManager.getEnabledFeatures()).not.toContain(name);
            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(`Feature ${name} not compatible with the current environment/browser and was not enabled.`);
            warnSpy.mockRestore();
        });

        it("sets disableAutoAttach when attachIfPossible is false", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            const result = featuresManager.enableFeature(name, 1, undefined, false);

            expect(result.disableAutoAttach).toBe(true);
        });

        it("throws when dependent features are missing", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ dependsOn: ["some-other-feature"] });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            expect(() => featuresManager.enableFeature(name, 1)).toThrow("Dependant features missing");
        });
    });

    describe("disableFeature", () => {
        it("disables an enabled feature and disposes it", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);

            featuresManager.enableFeature(name, 1);
            expect(featuresManager.getEnabledFeatures()).toContain(name);

            const result = featuresManager.disableFeature(name);
            expect(result).toBe(true);
            expect(featuresManager.getEnabledFeatures()).not.toContain(name);
        });

        it("returns false when feature is not enabled", () => {
            const result = featuresManager.disableFeature("never-enabled" as any);
            expect(result).toBe(false);
        });

        it("accepts feature class with Name property", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1);

            const result = featuresManager.disableFeature({ Name: name });
            expect(result).toBe(true);
        });

        // [the teardown callback of the old feature that enables the same name again, whether it throws afterwards, how the
        // old feature is disabled]
        const replacements = (["detach", "dispose"] as const).flatMap((callback) =>
            [false, true].flatMap((throws) => (["disableFeature", "dispose"] as const).map((entry) => [callback, throws, entry] as const))
        );

        it.each(replacements)(
            "removes only the entry it disabled when the old feature's %s enables the same name again (then throws: %s), through %s()",
            (callback, throws, entry) => {
                const name = uniqueFeatureName() as any;
                const error = new Error("teardown callback failed");
                const old = createMockFeature();
                const replacement = createMockFeature();
                let next = old;
                WebXRFeaturesManager.AddWebXRFeature(name, () => () => next, 1, true);
                featuresManager.enableFeature(name, 1);
                old.attached = true;
                next = replacement;
                // e.g. an application observer of what the teardown delivers enables the feature again, with new options
                const enableAgain = () => {
                    expect(featuresManager.enableFeature(name, 1)).toBe(replacement);
                    replacement.attached = true;
                    if (throws) {
                        throw error;
                    }
                };
                old.detach = vi.fn(() => {
                    old.attached = false;
                    if (callback === "detach") {
                        enableAgain();
                    }
                    return true;
                });
                old.dispose = vi.fn(() => {
                    if (callback === "dispose") {
                        enableAgain();
                    }
                });

                let surfaced: unknown;
                try {
                    if (entry === "disableFeature") {
                        featuresManager.disableFeature(name);
                    } else {
                        featuresManager.dispose();
                    }
                } catch (caught) {
                    surfaced = caught;
                }

                expect(surfaced).toBe(throws ? error : undefined);
                // The old feature is torn down once; the replacement is untouched and is the registered one.
                expect(old.detach).toHaveBeenCalledTimes(1);
                expect(old.dispose).toHaveBeenCalledTimes(1);
                expect(replacement.detach).not.toHaveBeenCalled();
                expect(replacement.dispose).not.toHaveBeenCalled();
                expect(featuresManager.getEnabledFeatures()).toEqual([name]);
                expect(featuresManager.getEnabledFeature(name)).toBe(replacement);
                // So the session's end still detaches it, and disabling it disposes it.
                sessionManager.onXRSessionEnded.notifyObservers(null);
                expect(replacement.detach).toHaveBeenCalledTimes(1);
                expect(featuresManager.disableFeature(name)).toBe(true);
                expect(replacement.dispose).toHaveBeenCalledTimes(1);
                expect(featuresManager.getEnabledFeatures()).toEqual([]);
            }
        );

        it("does nothing when a feature's own detach disables it again", () => {
            const name = uniqueFeatureName() as any;
            const feature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(feature), 1, true);
            featuresManager.enableFeature(name, 1);
            feature.attached = true;
            const nested: boolean[] = [];
            feature.detach = vi.fn(() => {
                feature.attached = false;
                nested.push(featuresManager.disableFeature(name));
                return true;
            });

            expect(featuresManager.disableFeature(name)).toBe(true);

            expect(nested).toEqual([false]);
            expect(feature.detach).toHaveBeenCalledTimes(1);
            expect(feature.dispose).toHaveBeenCalledTimes(1);
            expect(featuresManager.getEnabledFeatures()).toEqual([]);
        });
    });

    describe("getEnabledFeature", () => {
        it("returns the feature implementation", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1);

            const retrieved = featuresManager.getEnabledFeature(name);
            expect(retrieved).toBeDefined();
            expect(retrieved).toBe(mockFeature);
        });

        it("returns undefined for non-enabled features", () => {
            expect(featuresManager.getEnabledFeature("not-enabled" as any)).toBeUndefined();
        });
    });

    describe("attachFeature / detachFeature", () => {
        it("attachFeature calls attach on the feature implementation", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            const enabled = featuresManager.enableFeature(name, 1);

            // Reset the spy call count since enableFeature might have already called attach
            (enabled.attach as ReturnType<typeof vi.fn>).mockClear();

            featuresManager.attachFeature(name);

            expect(enabled.attach).toHaveBeenCalled();
        });

        it("detachFeature calls detach on the feature when attached", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            const enabled = featuresManager.enableFeature(name, 1);

            // Manually mark as attached so detachFeature will proceed
            (enabled as any).attached = true;

            featuresManager.detachFeature(name);

            expect(enabled.detach).toHaveBeenCalled();
        });

        it("attachFeature does nothing for non-enabled feature", () => {
            // Should not throw
            featuresManager.attachFeature("nonexistent-feature");
        });

        it("warns generically when an ordinary attachment fails", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ attach: vi.fn(() => false) });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            featuresManager.attachFeature(name);

            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(`Feature ${name} failed to attach`);
            warnSpy.mockRestore();
        });

        it("does not suppress an ordinary failure when auto-attach was already disabled", () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ attach: vi.fn(() => false), disableAutoAttach: true });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            featuresManager.attachFeature(name);

            expect(warnSpy).toHaveBeenCalledExactlyOnceWith(`Feature ${name} failed to attach`);
            expect(mockFeature.disableAutoAttach).toBe(true);
            warnSpy.mockRestore();
        });

        it("does not duplicate a specific warning when attachment intentionally disables auto-attach", () => {
            const name = uniqueFeatureName() as any;
            const warning = "The feature was disabled because a runtime capability is unavailable.";
            const mockFeature = createMockFeature();
            mockFeature.attach = vi.fn(() => {
                Logger.Warn(warning);
                mockFeature.disableAutoAttach = true;
                return false;
            });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1);
            const warnSpy = vi.spyOn(Logger, "Warn").mockImplementation(() => {});

            featuresManager.attachFeature(name);
            featuresManager.attachFeature(name);

            expect(warnSpy).toHaveBeenCalledTimes(2);
            expect(warnSpy.mock.calls).toEqual([[warning], [warning]]);
            warnSpy.mockRestore();
        });

        it("detachFeature does nothing for non-enabled feature", () => {
            // Should not throw
            featuresManager.detachFeature("nonexistent-feature");
        });

        const detachOrders: Array<[string, boolean[], boolean]> = [
            ["no feature's detach throws", [false, false, false], false],
            ["the first feature's detach throws", [true, false, false], false],
            ["the second feature's detach throws", [false, true, false], false],
            ["every feature's detach throws", [true, true, true], false],
            ["the first feature's detach disables the second feature", [false, false, false], true],
            ["the first feature's detach disables the second feature and then throws", [true, false, false], true],
        ];

        it.each(detachOrders)("detaches every attached feature when the session ends and %s, then surfaces the first error", (_, throws, firstDisablesSecond) => {
            const { errors, features, names } = enableThreeFeatures(throws, firstDisablesSecond);

            let surfaced: unknown;
            try {
                sessionManager.onXRSessionEnded.notifyObservers(null);
            } catch (error) {
                surfaced = error;
            }

            for (const feature of features) {
                expect(feature.detach).toHaveBeenCalledTimes(1);
                expect(feature.attached).toBe(false);
            }
            const firstThrowing = throws.indexOf(true);
            expect(surfaced).toBe(firstThrowing === -1 ? undefined : errors[firstThrowing]);
            // A feature disabled along the way is disposed and gone; the others stay enabled for the next session.
            expect(features[1].dispose).toHaveBeenCalledTimes(firstDisablesSecond ? 1 : 0);
            expect(featuresManager.getEnabledFeatures()).toEqual(firstDisablesSecond ? [names[0], names[2]] : names);
        });

        it("attaches the features that remain when the session starts and an earlier feature's attach disables a later one", () => {
            const { features, names } = enableThreeFeatures([false, false, false], false);
            for (const feature of features) {
                feature.attached = false;
            }
            features[0].attach = vi.fn(() => {
                features[0].attached = true;
                featuresManager.disableFeature(names[1]);
                return true;
            });

            sessionManager.onXRSessionInit.notifyObservers({} as XRSession);

            expect(features[0].attached).toBe(true);
            expect(features[1].attach).not.toHaveBeenCalled();
            expect(features[2].attach).toHaveBeenCalledTimes(1);
            expect(features[2].attached).toBe(true);
        });
    });

    describe("dispose", () => {
        it("disables all enabled features", () => {
            const nameA = uniqueFeatureName() as any;
            const nameB = uniqueFeatureName() as any;
            const mockFeature1 = createMockFeature();
            const mockFeature2 = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(nameA, createMockFeatureConstructor(mockFeature1), 1, true);
            WebXRFeaturesManager.AddWebXRFeature(nameB, createMockFeatureConstructor(mockFeature2), 1, true);

            featuresManager.enableFeature(nameA, 1);
            featuresManager.enableFeature(nameB, 1);

            featuresManager.dispose();

            expect(featuresManager.getEnabledFeatures()).toEqual([]);
        });

        // [detach throws per feature, the first feature's detach disables the second, the error expected to surface]
        const disposeOrders: Array<[boolean[], boolean, number]> = [
            [[true, false, false], false, 0],
            [[false, true, false], false, 1],
            [[true, true, true], false, 0],
            [[false, false, false], true, -1],
            [[true, false, false], true, 0],
            [[false, false, true], true, 2],
        ];

        it.each(disposeOrders)(
            "disables and disposes every feature when detaches throw (%j) and the first disables the second (%s), then surfaces the first error",
            (throws, firstDisablesSecond, surfacedIndex) => {
                const { errors, features } = enableThreeFeatures(throws, firstDisablesSecond);

                let surfaced: unknown;
                try {
                    featuresManager.dispose();
                } catch (error) {
                    surfaced = error;
                }

                for (const feature of features) {
                    expect(feature.detach).toHaveBeenCalledTimes(1);
                    expect(feature.attached).toBe(false);
                    expect(feature.dispose).toHaveBeenCalledTimes(1);
                }
                expect(featuresManager.getEnabledFeatures()).toEqual([]);
                expect(surfaced).toBe(surfacedIndex === -1 ? undefined : errors[surfacedIndex]);
            }
        );
    });

    describe("_extendXRSessionInitObject", () => {
        it("adds native feature names to requiredFeatures when required", async () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ xrNativeFeatureName: "hit-test" });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1, undefined, false, true);

            const init: XRSessionInit = {};
            const result = await featuresManager._extendXRSessionInitObject(init);

            expect(result.requiredFeatures).toContain("hit-test");
        });

        it("adds native feature names to optionalFeatures when not required", async () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ xrNativeFeatureName: "hand-tracking" });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1, undefined, false, false);

            const init: XRSessionInit = {};
            const result = await featuresManager._extendXRSessionInitObject(init);

            expect(result.optionalFeatures).toContain("hand-tracking");
        });

        it("does not duplicate native feature names", async () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({ xrNativeFeatureName: "anchors" });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1, undefined, false, true);

            const init: XRSessionInit = { requiredFeatures: ["anchors"] };
            const result = await featuresManager._extendXRSessionInitObject(init);

            const count = result.requiredFeatures!.filter((f) => f === "anchors").length;
            expect(count).toBe(1);
        });

        it("calls getXRSessionInitExtension when available", async () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature({
                getXRSessionInitExtension: vi.fn(async () => ({ optionalFeatures: ["extra-feature"] })),
            });
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1, undefined, false, false);

            const init: XRSessionInit = {};
            const result = await featuresManager._extendXRSessionInitObject(init);

            expect(result.optionalFeatures).toContain("extra-feature");
        });

        it("returns unchanged init when no features have native names", async () => {
            const name = uniqueFeatureName() as any;
            const mockFeature = createMockFeature();
            WebXRFeaturesManager.AddWebXRFeature(name, createMockFeatureConstructor(mockFeature), 1, true);
            featuresManager.enableFeature(name, 1, undefined, false);

            const init: XRSessionInit = {};
            const result = await featuresManager._extendXRSessionInitObject(init);

            expect(result.requiredFeatures).toBeUndefined();
            expect(result.optionalFeatures).toBeUndefined();
        });

        it("requests WebXRLayers as optional on WebGPU when XRGPUBinding is supported unless explicitly required, while keeping it required on WebGL", async () => {
            const mockLayers = createMockFeature({ xrNativeFeatureName: "layers" });
            WebXRFeaturesManager.AddWebXRFeature(WebXRFeatureName.LAYERS, createMockFeatureConstructor(mockLayers), 1, true);
            featuresManager.enableFeature(WebXRFeatureName.LAYERS, 1, undefined, false, true);

            const prevBinding = (globalThis as any).XRGPUBinding;
            const prevSubImage = (globalThis as any).XRGPUSubImage;
            const binding = vi.fn();
            binding.prototype.createProjectionLayer = vi.fn();
            binding.prototype.getViewSubImage = vi.fn();
            binding.prototype.getPreferredColorFormat = vi.fn();
            const subImage = vi.fn();
            subImage.prototype.getViewDescriptor = vi.fn();
            (globalThis as any).XRGPUBinding = binding;
            (globalThis as any).XRGPUSubImage = subImage;

            try {
                // WebGL engine keeps default required=true in requiredFeatures
                const webglInit = await featuresManager._extendXRSessionInitObject({});
                expect(webglInit.requiredFeatures).toEqual(["layers"]);
                expect(webglInit.optionalFeatures).toBeUndefined();

                // WebGPU engine with XRGPUBinding puts "layers" into optionalFeatures by default
                (engine as any)._isWebGPU = true;
                const webgpuDefaultInit = await featuresManager._extendXRSessionInitObject({});
                expect(webgpuDefaultInit.requiredFeatures).toBeUndefined();
                expect(webgpuDefaultInit.optionalFeatures).toEqual(["layers"]);

                // Explicit caller requiredFeatures: ["layers"] stays in requiredFeatures without duplicating into optionalFeatures
                const webgpuExplicitInit = await featuresManager._extendXRSessionInitObject({ requiredFeatures: ["layers"] });
                expect(webgpuExplicitInit.requiredFeatures).toEqual(["layers"]);
                expect(webgpuExplicitInit.optionalFeatures).toBeUndefined();
            } finally {
                (engine as any)._isWebGPU = false;
                (globalThis as any).XRGPUBinding = prevBinding;
                (globalThis as any).XRGPUSubImage = prevSubImage;
            }
        });
    });

    describe("WebXRFeatureName constants", () => {
        it("has expected feature name constants", () => {
            expect(WebXRFeatureName.ANCHOR_SYSTEM).toBe("xr-anchor-system");
            expect(WebXRFeatureName.BACKGROUND_REMOVER).toBe("xr-background-remover");
            expect(WebXRFeatureName.HIT_TEST).toBe("xr-hit-test");
            expect(WebXRFeatureName.MESH_DETECTION).toBe("xr-mesh-detection");
            expect(WebXRFeatureName.PLANE_DETECTION).toBe("xr-plane-detection");
            expect(WebXRFeatureName.POINTER_SELECTION).toBe("xr-controller-pointer-selection");
            expect(WebXRFeatureName.TELEPORTATION).toBe("xr-controller-teleportation");
            expect(WebXRFeatureName.HAND_TRACKING).toBe("xr-hand-tracking");
            expect(WebXRFeatureName.EYE_TRACKING).toBe("xr-eye-tracking");
            expect(WebXRFeatureName.NEAR_INTERACTION).toBe("xr-near-interaction");
            expect(WebXRFeatureName.DOM_OVERLAY).toBe("xr-dom-overlay");
            expect(WebXRFeatureName.LAYERS).toBe("xr-layers");
            expect(WebXRFeatureName.DEPTH_SENSING).toBe("xr-depth-sensing");
            expect(WebXRFeatureName.MOVEMENT).toBe("xr-controller-movement");
            expect(WebXRFeatureName.LIGHT_ESTIMATION).toBe("xr-light-estimation");
            expect(WebXRFeatureName.IMAGE_TRACKING).toBe("xr-image-tracking");
            expect(WebXRFeatureName.FEATURE_POINTS).toBe("xr-feature-points");
            expect(WebXRFeatureName.PHYSICS_CONTROLLERS).toBe("xr-physics-controller");
            expect(WebXRFeatureName.SPACE_WARP).toBe("xr-space-warp");
            expect(WebXRFeatureName.RAW_CAMERA_ACCESS).toBe("xr-raw-camera-access");
            expect(WebXRFeatureName.WALKING_LOCOMOTION).toBe("xr-walking-locomotion");
        });
    });
});
