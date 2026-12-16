import { type Node } from "core/node";
import { type INode } from "./glTFLoaderInterfaces";

const NodeVisibility = new WeakMap<Node, NonNullable<INode["_visibility"]>>();
const VisibilityAnimationTargets = new WeakMap<object, INode>();

/**
 * Gets the current local glTF visibility of an authored node, independently of its ancestors.
 * @param node A Babylon node loaded from glTF
 * @returns The local visibility, or undefined if the node has no glTF visibility state
 */
export function GetGLTFNodeVisibility(node: Node): boolean | undefined {
    return NodeVisibility.get(node)?.local;
}

/**
 * Gets the authored node associated with a loaded visibility animation target.
 * @param target A targeted animation's target
 * @returns The authored node, or undefined for other targets
 */
export function GetGLTFVisibilityAnimationTarget(target: unknown): Node | undefined {
    const node = target && typeof target === "object" ? VisibilityAnimationTargets.get(target) : undefined;
    return node?._babylonTransformNodeForSkin ?? node?._babylonTransformNode;
}

/** @internal */
export function RegisterGLTFVisibilityAnimationTarget(target: object, node: INode): void {
    VisibilityAnimationTargets.set(target, node);
}

/** @internal */
export function InitializeNodeVisibility(nodes: INode[], useCoreVisibility: boolean, extensionEnabled: boolean): void {
    for (const node of nodes) {
        const extension = extensionEnabled ? node.extensions?.KHR_node_visibility : undefined;
        node._visibility = {
            local: (extension ? extension.visible : useCoreVisibility ? node.visible : undefined) ?? true,
            effective: true,
            children: [],
            hiddenNodes: new Map(),
            hiddenLights: new Map(),
        };
        const target = node._babylonTransformNodeForSkin ?? node._babylonTransformNode;
        if (target) {
            NodeVisibility.set(target, node._visibility);
        }
    }
    for (const node of nodes) {
        node.parent?._visibility?.children.push(node);
    }
    for (const node of nodes) {
        if (!node.parent?._visibility) {
            UpdateNodeVisibility(node, true);
        }
    }
}

/** @internal */
export function SetNodeVisibility(node: INode, visible: boolean): void {
    if (!node._visibility) {
        throw new Error("Node visibility has not been initialized.");
    }
    node._visibility.local = visible;
    UpdateNodeVisibility(node, node.parent?._visibility?.effective ?? true);
}

/** @internal */
export function LinkNodeVisibility(parent: INode, children: INode[]): void {
    for (const child of children) {
        child.parent = parent;
        parent._visibility!.children.push(child);
        UpdateNodeVisibility(child, parent._visibility!.effective);
    }
}

function UpdateNodeVisibility(node: INode, parentVisible: boolean): void {
    const updates: { node: INode; visible: boolean }[] = [];
    // Capture descendants before hiding ancestors, since their visibility may be inherited.
    const collect = (current: INode, ancestorVisible: boolean) => {
        const state = current._visibility!;
        const visible = ancestorVisible && state.local;
        if (visible !== state.effective) {
            updates.push({ node: current, visible });
            if (!visible) {
                for (const target of [current._babylonTransformNode, current._babylonTransformNodeForSkin, ...(current._primitiveBabylonMeshes ?? [])]) {
                    if (target && !state.hiddenNodes.has(target)) {
                        const inherited = target.inheritVisibility;
                        target.inheritVisibility = false;
                        try {
                            state.hiddenNodes.set(target, target.isVisible);
                        } finally {
                            target.inheritVisibility = inherited;
                        }
                    }
                }
                for (const light of current._babylonLights ?? []) {
                    state.hiddenLights.set(light, light.isEnabled(false));
                }
            }
        }
        for (const child of state.children) {
            collect(child, visible);
        }
    };
    collect(node, parentVisible);

    for (const update of updates) {
        const state = update.node._visibility!;
        state.effective = update.visible;
        for (const [target, wasVisible] of state.hiddenNodes) {
            target.isVisible = update.visible ? wasVisible : false;
        }
        for (const [light, wasEnabled] of state.hiddenLights) {
            light.setEnabled(update.visible ? wasEnabled : false);
        }
        if (update.visible) {
            state.hiddenNodes.clear();
            state.hiddenLights.clear();
        }
    }
}
