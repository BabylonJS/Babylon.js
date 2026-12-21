/** This file must only contain pure code and pure imports */

import { type Nullable } from "../../types";
import { type Vector3 } from "../../Maths/math.vector.pure";
import { type PhysicsBody } from "./physicsBody";
import { TransformNode } from "../../Meshes/transformNode.pure";
import { Node } from "../../node";
import { type Observer } from "../../Misc/observable";

let _Registered = false;
/**
 * Register side effects for physicsV2PhysicsEngineComponent.
 * Safe to call multiple times; only the first call has an effect.
 */
export function RegisterPhysicsV2PhysicsEngineComponent(): void {
    if (_Registered) {
        return;
    }
    _Registered = true;

    Object.defineProperty(TransformNode.prototype, "_physicsBody", {
        get: function (this: TransformNode) {
            return this._nodeDataStorage._physicsBody;
        },
        set: function (this: TransformNode, value: Nullable<PhysicsBody>) {
            this._nodeDataStorage._physicsBody = value;
        },
        enumerable: false,
        configurable: true,
    });

    if (!Object.getOwnPropertyDescriptor(Node.prototype, "_disposePhysicsObserver")) {
        Object.defineProperty(Node.prototype, "_disposePhysicsObserver", {
            get: function (this: Node) {
                return this._nodeDataStorage._disposePhysicsObserver;
            },
            set: function (this: Node, value: Nullable<Observer<Node>>) {
                this._nodeDataStorage._disposePhysicsObserver = value;
            },
            enumerable: false,
            configurable: true,
        });
    }

    Object.defineProperty(TransformNode.prototype, "physicsBody", {
        get: function (this: TransformNode) {
            return this._nodeDataStorage._physicsBody;
        },
        set: function (this: TransformNode, value: Nullable<PhysicsBody>) {
            if (this._nodeDataStorage._physicsBody === value) {
                return;
            }
            if (this._nodeDataStorage._disposePhysicsObserver) {
                this.onDisposeObservable.remove(this._nodeDataStorage._disposePhysicsObserver);
            }

            this._nodeDataStorage._physicsBody = value;

            if (value) {
                this._nodeDataStorage._disposePhysicsObserver = this.onDisposeObservable.add(() => {
                    // Physics
                    if (this.physicsBody) {
                        this.physicsBody.dispose(/*!doNotRecurse*/);
                        this.physicsBody = null;
                    }
                });
            }
        },
        enumerable: true,
        configurable: true,
    });

    /**
     * Gets the current physics body
     * @returns a physics body or null
     */
    TransformNode.prototype.getPhysicsBody = function (): Nullable<PhysicsBody> {
        return this.physicsBody;
    };

    /**
     * Apply a physic impulse to the mesh
     * @param force defines the force to apply
     * @param contactPoint defines where to apply the force
     * @returns the current mesh
     * @see https://doc.babylonjs.com/features/featuresDeepDive/physics/usingPhysicsEngine
     */
    TransformNode.prototype.applyImpulse = function (force: Vector3, contactPoint: Vector3): TransformNode {
        if (!this.physicsBody) {
            throw new Error("No Physics Body for TransformNode");
        }
        this.physicsBody.applyImpulse(force, contactPoint);
        return this;
    };

    /**
     * Apply a physic angular impulse to the mesh
     * @param angularImpulse defines the torque to apply
     * @returns the current mesh
     * @see https://doc.babylonjs.com/features/featuresDeepDive/physics/usingPhysicsEngine
     */
    TransformNode.prototype.applyAngularImpulse = function (angularImpulse: Vector3): TransformNode {
        if (!this.physicsBody) {
            throw new Error("No Physics Body for TransformNode");
        }
        this.physicsBody.applyAngularImpulse(angularImpulse);
        return this;
    };

    /**
     * Apply a physic torque to the mesh
     * @param torque defines the torque to apply
     * @returns the current mesh
     * @see https://doc.babylonjs.com/features/featuresDeepDive/physics/usingPhysicsEngine
     */
    TransformNode.prototype.applyTorque = function (torque: Vector3): TransformNode {
        if (!this.physicsBody) {
            throw new Error("No Physics Body for TransformNode");
        }
        this.physicsBody.applyTorque(torque);
        return this;
    };
}
