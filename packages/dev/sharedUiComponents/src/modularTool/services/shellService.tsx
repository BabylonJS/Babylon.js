import { useResizeHandle, type UseResizeHandleParams } from "@fluentui-contrib/react-resize-handle";
import {
    type MenuTriggerProps,
    Button,
    Divider,
    Toolbar as FluentToolbar,
    makeStyles,
    Menu,
    MenuGroup,
    MenuGroupHeader,
    MenuItem,
    MenuList,
    MenuPopover,
    MenuTrigger,
    mergeClasses,
    SplitButton,
    Subtitle2Stronger,
    tokens,
    ToolbarRadioButton,
} from "@fluentui/react-components";
import { type ComponentType, type CSSProperties, type FunctionComponent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { type IDisposable, type Nullable } from "core/index";
import { type IService, type ServiceDefinition } from "../modularity/serviceDefinition";
import { type SettingDescriptor } from "./settingsStore";

import {
    LayoutColumnTwoFocusLeftFilled,
    LayoutColumnTwoFocusRightFilled,
    LayoutColumnTwoSplitLeftFocusBottomLeftFilled,
    LayoutColumnTwoSplitLeftFocusTopLeftFilled,
    LayoutColumnTwoSplitRightFocusBottomRightFilled,
    LayoutColumnTwoSplitRightFocusTopRightFilled,
    MoreHorizontalRegular,
    PanelLeftContractRegular,
    PanelLeftExpandRegular,
    PanelRightContractRegular,
    PanelRightExpandRegular,
    PictureInPictureEnterRegular,
} from "@fluentui/react-icons";
import { Fade as FluentFade } from "@fluentui/react-motion-components-preview";

import { Observable } from "core/Misc/observable";
import { ChildWindow } from "shared-ui-components/fluent/hoc/childWindow";
import { Collapse } from "shared-ui-components/fluent/primitives/collapse";
import { Tooltip } from "shared-ui-components/fluent/primitives/tooltip";
import { ErrorBoundary } from "../components/errorBoundary";
import { TeachingMoment } from "../components/teachingMoment";
import { Theme } from "../components/theme";
import { useOrderedObservableCollection } from "../hooks/observableHooks";
import { useSetting } from "../hooks/settingsHooks";
import { MakePopoverTeachingMoment } from "../hooks/teachingMomentHooks";
import { ObservableCollection } from "../misc/observableCollection";

/**
 * Setting descriptor for persisting side pane dock location overrides.
 */
export const SidePaneDockOverridesSettingDescriptor: SettingDescriptor<
    Record<string, Readonly<{ horizontalLocation: HorizontalLocation; verticalLocation: VerticalLocation }> | undefined>
> = {
    key: "SidePaneDockOverrides",
    defaultValue: {},
};

/**
 * Setting descriptor for persisting the left side pane width adjustment.
 */
export const LeftSidePaneWidthAdjustSettingDescriptor: SettingDescriptor<number> = {
    key: "Shell/LeftPane/WidthAdjust",
    defaultValue: 0,
};

/**
 * Setting descriptor for persisting the left side pane height adjustment.
 */
export const LeftSidePaneHeightAdjustSettingDescriptor: SettingDescriptor<number> = {
    key: "Shell/LeftPane/HeightAdjust",
    defaultValue: 0,
};

/**
 * Setting descriptor for persisting the right side pane width adjustment.
 */
export const RightSidePaneWidthAdjustSettingDescriptor: SettingDescriptor<number> = {
    key: "Shell/RightPane/WidthAdjust",
    defaultValue: 0,
};

/**
 * Setting descriptor for persisting the right side pane height adjustment.
 */
export const RightSidePaneHeightAdjustSettingDescriptor: SettingDescriptor<number> = {
    key: "Shell/RightPane/HeightAdjust",
    defaultValue: 0,
};

/**
 * Represents a horizontal location in the shell layout.
 */
export type HorizontalLocation = "left" | "right";

/**
 * Represents a vertical location in the shell layout.
 */
export type VerticalLocation = "top" | "bottom";

type TeachingMomentInfo = boolean | { readonly title: string; readonly description: string };

type DockLocation = `${VerticalLocation}-${HorizontalLocation}` | `full-${HorizontalLocation}`;

/**
 * Describes an item that can be added to one of the shell's toolbars.
 */
export type ToolbarItemDefinition = {
    /**
     * A unique key for the toolbar item.
     */
    key: string;

    /**
     * The component to render for the toolbar item.
     */
    component: ComponentType;

    /**
     * An optional order for the toolbar item, relative to other items.
     * Defaults to 0.
     */
    order?: number;

    /**
     * The horizontal location of the toolbar item.
     * Can be either "left" or "right".
     * In "compact" toolbar mode, "left" and "right" mean the "compact" toolbars at the top/bottom of the left/right side panes.
     * In "full" toolbar mode, "left" and "right" mean the left side and right side of the full width toolbars above/below the side panes.
     */
    horizontalLocation: HorizontalLocation;

    /**
     * The vertical location of the toolbar item.
     * Can be either "top" or "bottom".
     */
    verticalLocation: VerticalLocation;

    /**
     * An optional display name for the toolbar item, used for teaching moments, tooltips, etc.
     */
    displayName?: string;

    /**
     * An optional teaching moment info. The default assumes the toolbar item was added by an extension and provides a generic title and description based on the display name or id, which is helpful for discoverability of new items.
     * Set this to false to suppress the teaching moment, which may be desirable for built in items or items that are added in a non-dynamic way.
     * Set it to an object with a title and description to provide a custom teaching moment, which may be desirable if the generic title and description are not sufficient.
     * Teaching moments are more helpful for dynamically added items, possibly from extensions.
     */
    teachingMoment?: TeachingMomentInfo;
};

/**
 * Describes a side pane that can be added to the shell's left or right side.
 */
export type SidePaneDefinition = {
    /**
     * A unique key for the side pane.
     */
    key: string;

    /**
     * An icon component to render for the pane tab.
     */
    icon: ComponentType;

    /**
     * The component to render for the side pane's content.
     */
    content: ComponentType;

    /**
     * An optional order for the side pane, relative to other panes.
     * Defaults to 0.
     */
    order?: number;

    /**
     * The horizontal location of the side pane.
     * Can be either "left" or "right".
     */
    horizontalLocation: HorizontalLocation;

    /**
     * The vertical location of the side pane.
     * Can be either "top" or "bottom".
     */
    verticalLocation: VerticalLocation;

    /**
     * The title of the side pane, displayed as a standardized header at the top of the pane.
     */
    title: string;

    /**
     * An optional teaching moment info. The default assumes the side pane was added by an extension and provides a generic title and description based on the display name or id, which is helpful for discoverability of new items.
     * Set this to false to suppress the teaching moment, which may be desirable for built in items or items that are added in a non-dynamic way.
     * Set it to an object with a title and description to provide a custom teaching moment, which may be desirable if the generic title and description are not sufficient.
     * Teaching moments are more helpful for dynamically added panes, possibly from extensions.
     */
    teachingMoment?: TeachingMomentInfo;

    /**
     * Keep the pane mounted even when it is not visible. This is useful if you don't want the
     * user to lose the complex visual state when switching between tabs.
     */
    keepMounted?: boolean;

    /**
     * Whether the pane's containing side pane can be moved to a child window.
     * Defaults to true. If any pane in a side pane container disables undocking, the container
     * remains docked because top and bottom panes move together.
     */
    allowUndock?: boolean;

    /**
     * Whether the pane can be moved to another shell location.
     * Defaults to true.
     */
    allowDocking?: boolean;
};

type RegisteredSidePane = {
    readonly key: string;
    select(): void;
};

type SidePaneContainer = {
    readonly isDocked: boolean;
    dock(): void;
    undock(): void;
    readonly isCollapsed: boolean;
    collapse(): void;
    expand(): void;
};

/**
 * Returns whether a side pane container can be moved to a child window.
 * A container moves all of its top and bottom panes together, so one restrictive pane keeps the
 * complete container docked.
 * @param sidePanes The panes currently hosted by one side pane container.
 * @returns True when every pane permits undocking.
 */
export function _CanUndockSidePaneContainer(sidePanes: readonly Readonly<SidePaneDefinition>[]): boolean {
    return sidePanes.every((entry) => entry.allowUndock !== false);
}

/**
 * Describes content that can be added to the shell's central area (between the side panes and toolbars - e.g. the main content).
 */
export type CentralContentDefinition = {
    /**
     * A unique key for the central content.
     */
    key: string;

    /**
     * The component to render for the central content.
     */
    component: ComponentType;

    /**
     * An optional order for content, relative to other central content.
     * Defaults to 0.
     */
    order?: number;
};

/**
 * The unique identity symbol for the root component service.
 */
export const RootComponentServiceIdentity = Symbol("RootComponent");

/**
 * Exposes a top level component that should be rendered as the React root.
 */
export interface IRootComponentService extends IService<typeof RootComponentServiceIdentity> {
    /**
     * The root component that should be rendered as the React root.
     */
    readonly rootComponent: ComponentType;
}

/**
 * The unique identity symbol for the shell service.
 */
export const ShellServiceIdentity = Symbol("ShellService");

/**
 * Provides a shell for the application, including toolbars, side panes, and central content.
 * This service allows adding toolbar items, side panes, and central content dynamically.
 */
export interface IShellService extends IService<typeof ShellServiceIdentity> {
    /**
     * Adds a new item to one of the shell's toolbars.
     * @param item Defines the item to add.
     */
    addToolbarItem(item: Readonly<ToolbarItemDefinition>): IDisposable;

    /**
     * Adds a new side pane to the shell.
     * @param pane Defines the side pane to add.
     */
    addSidePane(pane: Readonly<SidePaneDefinition>): IDisposable;

    /**
     * Adds new central content to the shell.
     * @param content Defines the content area to add.
     */
    addCentralContent(content: Readonly<CentralContentDefinition>): IDisposable;

    /**
     * The left side pane container.
     */
    readonly leftSidePaneContainer: Nullable<SidePaneContainer>;

    /**
     * The right side pane container.
     */
    readonly rightSidePaneContainer: Nullable<SidePaneContainer>;

    /**
     * The side panes currently present in the shell.
     */
    readonly sidePanes: readonly RegisteredSidePane[];
}

type ToolbarMode = "full" | "compact";

/**
 * Options for configuring the shell service.
 */
export type ShellServiceOptions = {
    /**
     * The default width of the left side pane.
     */
    leftPaneDefaultWidth?: number;

    /**
     * The minimum width of the left side pane.
     */
    leftPaneMinWidth?: number;

    /**
     * The default width of the right side pane.
     */
    rightPaneDefaultWidth?: number;

    /**
     * The minimum width of the right side pane.
     */
    rightPaneMinWidth?: number;

    /**
     * The mode of the toolbars.
     * Can be either "full" (default) or "compact".
     * In "full" mode, toolbars are displayed above and below the side panes.
     * In "compact" mode, toolbars are displayed at the top and bottom of the left and right side panes.
     */
    toolbarMode?: ToolbarMode;

    /**
     * Whether the left side pane should start collapsed. Default is false.
     */
    leftPaneDefaultCollapsed?: boolean;

    /**
     * Whether the right side pane should start collapsed. Default is false.
     */
    rightPaneDefaultCollapsed?: boolean;

    /**
     * A function that can remap the default location of side panes.
     * @param sidePane The side pane to remap.
     * @returns The new location for the side pane.
     */
    sidePaneRemapper?: (sidePane: Readonly<SidePaneDefinition>) => Nullable<{ horizontalLocation: HorizontalLocation; verticalLocation: VerticalLocation }>;
};

/**
 * Named CSS container used by responsive shell container queries.
 * Hosts with a definite width and height (such as Inspector) opt into responsive
 * breakpoints by setting `container-type: size; container-name: babylon-shell;`
 * on their sized host container, leaving content-sized ModularTool hosts unaffected.
 */
export const ShellContainerName = "babylon-shell";
/** CSS variable that controls the maximum expanded side-pane height in the stacked shell layout. */
export const ShellStackedPaneMaxHeightCssVar = "--shell-stacked-pane-max-height";
/** CSS variable that controls whether central content participates in the stacked shell layout. */
export const ShellStackedCentralContentDisplayCssVar = "--shell-stacked-central-content-display";
/** CSS variable that overrides a side pane's width for host-specific responsive layouts. */
export const ShellPaneWidthOverrideCssVar = "--shell-pane-width-override";
/** CSS variable that overrides the compact side pane maximum width. */
export const ShellCompactPaneMaxWidthOverrideCssVar = "--shell-compact-pane-max-width-override";
/** CSS variable that controls whether the side pane collapse control is displayed. */
export const ShellPaneCollapseDisplayCssVar = "--shell-pane-collapse-display";

const PaneWidthCssVar = "--shell-pane-width";
const CompactPaneMaxWidthCssVar = "--shell-compact-pane-max-width";
const BottomPaneHeightCssVar = "--shell-bottom-pane-height";

// Complementary CSS Container Queries Level 4 ranges partitioning all container sizes
// cleanly at exact boundaries (no gaps or overlaps, including fractional dimensions):
const ResponsiveLayoutQuery = `@container ${ShellContainerName} (width <= 960px)`;
// 1. Narrow & tall (e.g. phone portrait): stack panes below the central canvas at full width.
const StackedLayoutQuery = `@container ${ShellContainerName} (width <= 560px) and (height >= 420px)`;
// 2. Medium width & tall (e.g. tablet / split editor): keep side-by-side with clamped pane widths.
const CompactHorizontalQuery = `@container ${ShellContainerName} (width > 560px) and (width <= 960px) and (height >= 420px)`;
// 3. Short landscape (e.g. phone landscape): keep side-by-side with clamped pane widths rather than stacking into thin strips.
const ShortLandscapeQuery = `@container ${ShellContainerName} (width <= 960px) and (height < 420px)`;
// 4. Short vertical clamp range: when container height <= 520px, the bottom pane's `clamp(200px, ..., 100% - 300px)` has
// little or no usable drag range, so disable the vertical divider without mutating the saved desktop height preference.
const VerticalClampCollapsedQuery = `@container ${ShellContainerName} (height <= 520px)`;

const useStyles = makeStyles({
    mainView: {
        flex: 1,
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        backgroundColor: tokens.colorTransparentBackground,
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            minHeight: 0,
        },
    },
    verticallyCentralContent: {
        flexGrow: 1,
        display: "flex",
        overflow: "hidden",
        backgroundColor: tokens.colorTransparentBackground,
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            minHeight: 0,
        },
        [StackedLayoutQuery]: {
            flexDirection: "column",
        },
    },
    barDiv: {
        display: "flex",
        flexDirection: "row",
        flex: "0 0 auto",
        height: "36px",
        backgroundColor: tokens.colorNeutralBackground2,
        pointerEvents: "auto",
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            overflow: "hidden",
        },
        [StackedLayoutQuery]: {
            height: "32px",
        },
        [ShortLandscapeQuery]: {
            height: "28px",
        },
    },
    bar: {
        display: "flex",
        flex: "1",
        overflowX: "hidden",
        overflowY: "hidden",
        padding: `${tokens.spacingVerticalXXS} ${tokens.spacingHorizontalXXS}`,
        borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
        [ResponsiveLayoutQuery]: {
            flex: "1 1 0",
            minWidth: 0,
            overflowX: "auto",
            overflowY: "hidden",
            scrollbarWidth: "none",
        },
    },
    barWithItems: {
        [ResponsiveLayoutQuery]: {
            // Give populated action strips proportional flex basis alongside the tab strip while
            // keeping minWidth: 0 so they yield space and never push the collapse/undock control off-row.
            flex: "1 1 64px",
            minWidth: 0,
        },
    },
    barTop: {
        borderTopWidth: 0,
    },
    barBottom: {
        borderTop: `1px solid ${tokens.colorNeutralStroke2}`,
    },
    barLeft: {
        marginRight: "auto",
        display: "flex",
        alignItems: "center",
        flexDirection: "row",
        columnGap: tokens.spacingHorizontalSNudge,
        [ResponsiveLayoutQuery]: {
            flexShrink: 0,
        },
    },
    barRight: {
        marginLeft: "auto",
        display: "flex",
        alignItems: "center",
        flexDirection: "row-reverse",
        columnGap: tokens.spacingHorizontalSNudge,
        [ResponsiveLayoutQuery]: {
            flexShrink: 0,
        },
    },
    barItem: {
        display: "flex",
    },
    paneTabListDiv: {
        backgroundColor: tokens.colorNeutralBackground1,
        flex: "0 0 auto",
        display: "flex",
        [ResponsiveLayoutQuery]: {
            flex: "0 1 auto",
            minWidth: 0,
            overflow: "hidden",
        },
    },
    paneTabListDivLeft: {
        flexDirection: "row-reverse",
    },
    paneTabListDivRight: {
        flexDirection: "row",
    },
    paneCollapseButton: {
        display: `var(${ShellPaneCollapseDisplayCssVar}, inline-flex)`,
        padding: `0 0 0 ${tokens.spacingHorizontalXS}`,
        borderBottom: `1px solid ${tokens.colorNeutralStroke2}`,
        backgroundColor: tokens.colorNeutralBackground2,
        [ResponsiveLayoutQuery]: {
            flexShrink: 0,
        },
    },
    paneCollapseButtonWithLeftBorder: {
        borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
    },
    paneCollapseButtonWithRightBorder: {
        borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
    },
    collapseMenuPopover: {
        minWidth: 0,
    },
    pane: {
        backgroundColor: tokens.colorNeutralBackground2,
        display: "flex",
        flex: 1,
        alignItems: "stretch",
        overflow: "hidden",
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            minHeight: 0,
        },
        [CompactHorizontalQuery]: {
            "> *": {
                width: `var(${ShellPaneWidthOverrideCssVar}, auto)`,
            },
        },
        [ShortLandscapeQuery]: {
            "> *": {
                width: `var(${ShellPaneWidthOverrideCssVar}, auto)`,
            },
        },
        [StackedLayoutQuery]: {
            flexDirection: "column",
            width: "100%",
            "> *": {
                flex: 1,
                width: "100%",
                minWidth: 0,
                minHeight: 0,
            },
        },
    },
    paneLeft: {
        flexDirection: "row",
    },
    paneRight: {
        flexDirection: "row-reverse",
    },
    paneOuterContainer: {
        display: "flex",
        flexDirection: "column",
        // Side panes hold the width requested by their `style.width` (or saved/dragged value)
        // and never give it up to a neighboring pane growing. Without this, dragging the left
        // pane wider would also squeeze the right pane (proportional flex-shrink). The central
        // content (`flex-grow: 1`) is the only flex item that absorbs the change.
        flexShrink: 0,
        overflowX: "hidden",
        overflowY: "hidden",
        zIndex: 1,
        pointerEvents: "auto",
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            minHeight: 0,
        },
        [CompactHorizontalQuery]: {
            width: `var(${ShellPaneWidthOverrideCssVar}, auto)`,
            maxWidth: `var(${ShellCompactPaneMaxWidthOverrideCssVar}, var(${CompactPaneMaxWidthCssVar}))`,
        },
        [ShortLandscapeQuery]: {
            width: `var(${ShellPaneWidthOverrideCssVar}, auto)`,
            maxWidth: `var(${ShellCompactPaneMaxWidthOverrideCssVar}, var(${CompactPaneMaxWidthCssVar}))`,
        },
        [StackedLayoutQuery]: {
            width: "100%",
            maxWidth: "100%",
        },
    },
    paneOuterContainerExpanded: {
        [StackedLayoutQuery]: {
            flexGrow: 1,
            flexShrink: 1,
            flexBasis: `var(${ShellStackedPaneMaxHeightCssVar}, 48%)`,
            maxHeight: `var(${ShellStackedPaneMaxHeightCssVar}, 48%)`,
        },
    },
    paneInnerContainer: {
        display: "flex",
        flexDirection: "column",
        flexShrink: 0,
        overflowX: "hidden",
        overflowY: "hidden",
        zIndex: 1,
        pointerEvents: "auto",
        width: `var(${PaneWidthCssVar})`,
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            minHeight: 0,
            height: "100%",
        },
        [CompactHorizontalQuery]: {
            width: `min(var(${PaneWidthCssVar}), var(${ShellCompactPaneMaxWidthOverrideCssVar}, var(${CompactPaneMaxWidthCssVar})))`,
        },
        [ShortLandscapeQuery]: {
            width: `min(var(${PaneWidthCssVar}), var(${ShellCompactPaneMaxWidthOverrideCssVar}, var(${CompactPaneMaxWidthCssVar})))`,
            overflowY: "auto",
        },
        [StackedLayoutQuery]: {
            flex: 1,
            width: "100%",
            maxWidth: "100%",
            overflowY: "auto",
        },
    },
    paneContent: {
        display: "flex",
        flexGrow: 1,
        flexDirection: "column",
        overflow: "hidden",
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            minHeight: 0,
        },
    },
    splitPaneSection: {
        [StackedLayoutQuery]: {
            flexGrow: 1,
            flexShrink: 0,
            flexBasis: "148px",
            minHeight: "112px",
            height: "148px",
        },
        [ShortLandscapeQuery]: {
            flexGrow: 1,
            flexShrink: 0,
            flexBasis: "112px",
            minHeight: "96px",
            height: "112px",
        },
    },
    bottomPaneResizable: {
        height: `var(${BottomPaneHeightCssVar})`,
        flexGrow: 0,
        flexShrink: 0,
        flexBasis: "auto",
    },
    unselectedPane: {
        display: "none",
    },
    paneHeaderDiv: {
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        height: "36px",
        backgroundColor: tokens.colorNeutralBackground1,
        color: tokens.colorNeutralForeground1,
        [ResponsiveLayoutQuery]: {
            flexShrink: 0,
        },
        [StackedLayoutQuery]: {
            height: "32px",
        },
        [ShortLandscapeQuery]: {
            height: "28px",
        },
    },
    paneHeaderText: {
        flex: 1,
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        },
    },
    paneHeaderTextNoIcon: {
        marginLeft: tokens.spacingHorizontalM,
    },
    paneHeaderIcon: {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100%",
        aspectRatio: "1",
        fontSize: "20px",
    },
    paneHeaderButton: {
        color: "inherit",
    },
    paneDivider: {
        flex: "0 0 auto",
        marginTop: tokens.spacingVerticalM,
        margin: "0",
        minHeight: tokens.spacingVerticalM,
        cursor: "ns-resize",
        alignItems: "end",
        [StackedLayoutQuery]: {
            display: "none",
        },
        [VerticalClampCollapsedQuery]: {
            display: "none",
        },
    },
    paneStaticDivider: {
        display: "none",
        flex: "0 0 auto",
        marginTop: tokens.spacingVerticalM,
        margin: "0",
        minHeight: tokens.spacingVerticalM,
        cursor: "default",
        pointerEvents: "none",
        alignItems: "end",
        [StackedLayoutQuery]: {
            display: "flex",
        },
        [VerticalClampCollapsedQuery]: {
            display: "flex",
        },
    },
    tabToolbar: {
        padding: 0,
        borderLeft: `1px solid ${tokens.colorNeutralStroke2}`,
        borderRight: `1px solid ${tokens.colorNeutralStroke2}`,
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
            overflowX: "auto",
            scrollbarWidth: "none",
        },
    },
    tab: {
        display: "flex",
        height: "100%",
        boxSizing: "border-box",
        justifyContent: "center",
        border: `1px solid ${tokens.colorNeutralStroke2}`,
        borderTop: "none",
    },
    firstTab: {
        borderLeftColor: "transparent",
    },
    lastTab: {
        borderRightColor: "transparent",
    },
    selectedTab: {
        borderBottom: "none",
    },
    unselectedTab: {
        borderLeftColor: "transparent",
        borderRightColor: "transparent",
    },
    tabRadioButton: {
        backgroundColor: "transparent",
        borderRadius: 0,
    },
    resizer: {
        width: "8px",
        cursor: "ew-resize",
        zIndex: 1000,
        [ResponsiveLayoutQuery]: {
            display: "none",
        },
    },
    resizerLeft: {
        marginRight: "-8px",
        transform: "translateX(-8px)",
    },
    resizerRight: {
        marginLeft: "-8px",
        transform: "translateX(8px)",
    },
    centralContent: {
        position: "relative",
        flexGrow: 1,
        display: "flex",
        overflow: "hidden",
        backgroundColor: tokens.colorTransparentBackground,
        "> *": {
            pointerEvents: "auto",
        },
        [ResponsiveLayoutQuery]: {
            minWidth: 0,
        },
        [CompactHorizontalQuery]: {
            minHeight: 0,
        },
        [ShortLandscapeQuery]: {
            minHeight: 0,
        },
        [StackedLayoutQuery]: {
            order: -1,
            flexBasis: "52%",
            minHeight: "46%",
        },
    },
    expandButtonContainer: {
        position: "absolute",
    },
    expandButtonContainerLeft: {
        left: 0,
    },
    expandButtonContainerRight: {
        right: 0,
    },
    expandButton: {},
});

const DockMenu: FunctionComponent<
    Pick<MenuTriggerProps, "children"> & { openOnContext?: boolean; sidePaneId: string; dockOptions: Map<DockLocation, (sidePaneKey: string) => void> }
> = (props) => {
    const { openOnContext, sidePaneId, dockOptions, children } = props;

    const dockLeft = dockOptions.get("full-left");
    const dockTopLeft = dockOptions.get("top-left");
    const dockBottomLeft = dockOptions.get("bottom-left");
    const dockRight = dockOptions.get("full-right");
    const dockTopRight = dockOptions.get("top-right");
    const dockBottomRight = dockOptions.get("bottom-right");

    return (
        <Menu openOnContext={openOnContext}>
            <MenuTrigger disableButtonEnhancement>{children}</MenuTrigger>
            <Theme>
                <MenuPopover>
                    <MenuList>
                        <MenuGroup>
                            <MenuGroupHeader>Dock</MenuGroupHeader>
                            {dockLeft && (
                                <MenuItem icon={<LayoutColumnTwoFocusLeftFilled />} onClick={() => dockLeft(sidePaneId)}>
                                    Left
                                </MenuItem>
                            )}
                            {dockTopLeft && (
                                <MenuItem icon={<LayoutColumnTwoSplitLeftFocusTopLeftFilled />} onClick={() => dockTopLeft(sidePaneId)}>
                                    Top Left
                                </MenuItem>
                            )}
                            {dockBottomLeft && (
                                <MenuItem icon={<LayoutColumnTwoSplitLeftFocusBottomLeftFilled />} onClick={() => dockBottomLeft(sidePaneId)}>
                                    Bottom Left
                                </MenuItem>
                            )}
                            {dockRight && (
                                <MenuItem icon={<LayoutColumnTwoFocusRightFilled />} onClick={() => dockRight(sidePaneId)}>
                                    Right
                                </MenuItem>
                            )}
                            {dockTopRight && (
                                <MenuItem icon={<LayoutColumnTwoSplitRightFocusTopRightFilled />} onClick={() => dockTopRight(sidePaneId)}>
                                    Top Right
                                </MenuItem>
                            )}
                            {dockBottomRight && (
                                <MenuItem icon={<LayoutColumnTwoSplitRightFocusBottomRightFilled />} onClick={() => dockBottomRight(sidePaneId)}>
                                    Bottom Right
                                </MenuItem>
                            )}
                        </MenuGroup>
                    </MenuList>
                </MenuPopover>
            </Theme>
        </Menu>
    );
};

const PaneHeader: FunctionComponent<{ id: string; title: string; icon?: ComponentType; dockOptions: Map<DockLocation, (sidePaneKey: string) => void> }> = (props) => {
    const { id, title, dockOptions } = props;

    const classes = useStyles();

    return (
        <div className={classes.paneHeaderDiv}>
            {props.icon && (
                <div className={classes.paneHeaderIcon}>
                    <props.icon />
                </div>
            )}
            <Subtitle2Stronger className={mergeClasses(classes.paneHeaderText, !props.icon && classes.paneHeaderTextNoIcon)}>{title}</Subtitle2Stronger>
            {dockOptions.size > 0 && (
                <DockMenu sidePaneId={id} dockOptions={dockOptions}>
                    <Button className={classes.paneHeaderButton} appearance="transparent" icon={<MoreHorizontalRegular />} aria-label={`${title} pane options`} />
                </DockMenu>
            )}
        </div>
    );
};

// This is a wrapper for an item in a toolbar that simply adds a teaching moment, which is useful for dynamically added items, possibly from extensions.
const ToolbarItem: FunctionComponent<{
    verticalLocation: VerticalLocation;
    horizontalLocation: HorizontalLocation;
    id: string;
    component: ComponentType;
    displayName?: string;
    teachingMoment?: TeachingMomentInfo;
}> = (props) => {
    // eslint-disable-next-line @typescript-eslint/naming-convention
    const { verticalLocation, horizontalLocation, id, component: Component, displayName } = props;
    const classes = useStyles();

    const useTeachingMoment = useMemo(() => MakePopoverTeachingMoment(`Bar/${verticalLocation}/${horizontalLocation}/${displayName ?? id}`), [displayName, id]);
    const teachingMoment = useTeachingMoment(props.teachingMoment === false);

    const title = typeof props.teachingMoment === "object" ? props.teachingMoment.title : (displayName ?? id);
    const description = typeof props.teachingMoment === "object" ? props.teachingMoment.description : `The "${displayName ?? id}" extension can be accessed here.`;

    return (
        <>
            <TeachingMoment {...teachingMoment} shouldDisplay={teachingMoment.shouldDisplay} title={title} description={description} />
            <div className={classes.barItem} ref={teachingMoment.targetRef}>
                <Component />
            </div>
        </>
    );
};

// TODO: Handle overflow, possibly via https://react.fluentui.dev/?path=/docs/components-overflow--docs with priority.
// This component just renders a toolbar with left aligned toolbar items on the left and right aligned toolbar items on the right.
const Toolbar: FunctionComponent<{ location: VerticalLocation; components: Readonly<ToolbarItemDefinition[]> }> = ({ location, components }) => {
    const classes = useStyles();

    const leftComponents = useMemo(() => components.filter((entry) => entry.horizontalLocation === "left"), [components]);
    const rightComponents = useMemo(() => components.filter((entry) => entry.horizontalLocation === "right"), [components]);

    return (
        <div className={mergeClasses(classes.bar, components.length > 0 && classes.barWithItems, location === "top" ? classes.barTop : classes.barBottom)}>
            <div className={classes.barLeft}>
                {leftComponents.map((entry) => (
                    <ToolbarItem
                        key={entry.key}
                        verticalLocation={location}
                        horizontalLocation={entry.horizontalLocation}
                        id={entry.key}
                        component={entry.component}
                        displayName={entry.displayName}
                        teachingMoment={entry.teachingMoment}
                    />
                ))}
            </div>
            <div className={classes.barRight}>
                {rightComponents.map((entry) => (
                    <ToolbarItem
                        key={entry.key}
                        verticalLocation={location}
                        horizontalLocation={entry.horizontalLocation}
                        id={entry.key}
                        component={entry.component}
                        displayName={entry.displayName}
                        teachingMoment={entry.teachingMoment}
                    />
                ))}
            </div>
        </div>
    );
};

// This is a wrapper for a tab in a side pane that simply adds a teaching moment, which is useful for dynamically added items, possibly from extensions.
const SidePaneTab: FunctionComponent<
    { location: HorizontalLocation; id: string; isSelected: boolean; isFirst: boolean; isLast: boolean; dockOptions: Map<DockLocation, (sidePaneKey: string) => void> } & Pick<
        Readonly<SidePaneDefinition>,
        "title" | "icon" | "teachingMoment"
    >
> = (props) => {
    const {
        location,
        id,
        isSelected,
        isFirst,
        isLast,
        dockOptions,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        icon: Icon,
        title,
    } = props;
    const classes = useStyles();
    const useTeachingMoment = useMemo(() => MakePopoverTeachingMoment(`Pane/${location}/${title ?? id}`), [title, id]);
    const teachingMoment = useTeachingMoment(props.teachingMoment === false);

    const tabClass = mergeClasses(
        classes.tab,
        isSelected ? classes.selectedTab : classes.unselectedTab,
        isFirst ? classes.firstTab : undefined,
        isLast ? classes.lastTab : undefined
    );

    return (
        <>
            <TeachingMoment
                {...teachingMoment}
                shouldDisplay={teachingMoment.shouldDisplay}
                title={typeof props.teachingMoment === "object" ? props.teachingMoment.title : (title ?? "Extension")}
                description={typeof props.teachingMoment === "object" ? props.teachingMoment.description : `The "${title ?? id}" extension can be accessed here.`}
            />
            <div className={tabClass}>
                {dockOptions.size > 0 ? (
                    <DockMenu openOnContext sidePaneId={id} dockOptions={dockOptions}>
                        <Tooltip content={title ?? id}>
                            <ToolbarRadioButton
                                ref={teachingMoment.targetRef}
                                appearance="transparent"
                                className={classes.tabRadioButton}
                                aria-label={title ?? id}
                                name="selectedTab"
                                value={id}
                                icon={{
                                    children: <Icon />,
                                }}
                            />
                        </Tooltip>
                    </DockMenu>
                ) : (
                    <Tooltip content={title ?? id}>
                        <ToolbarRadioButton
                            ref={teachingMoment.targetRef}
                            appearance="transparent"
                            className={classes.tabRadioButton}
                            aria-label={title ?? id}
                            name="selectedTab"
                            value={id}
                            icon={{
                                children: <Icon />,
                            }}
                        />
                    </Tooltip>
                )}
            </div>
        </>
    );
};

// This hook provides a side pane container and the tab list.
// In "compact" mode, the tab list is integrated into the pane itself.
// In "full" mode, the returned tab list is later injected into the toolbar.
function usePane(
    location: HorizontalLocation,
    defaultWidth: number,
    minWidth: number,
    sidePanes: SidePaneDefinition[],
    onSelectSidePane: Observable<string>,
    dockOperations: Map<DockLocation, (sidePaneKey: string) => void>,
    toolbarMode: ToolbarMode,
    topBarItems: Readonly<ToolbarItemDefinition[]>,
    bottomBarItems: Readonly<ToolbarItemDefinition[]>,
    initialCollapsed: boolean
) {
    const classes = useStyles();

    const [topSelectedTab, setTopSelectedTab] = useState<SidePaneDefinition>();
    const [bottomSelectedTab, setBottomSelectedTab] = useState<SidePaneDefinition>();
    const [collapsed, setCollapsed] = useState(initialCollapsed);
    const childWindow = useRef<ChildWindow>(null);
    const [isChildWindowOpen, setIsChildWindowOpen] = useState(false);
    const paneContainerRef = useRef<HTMLDivElement>(null);

    const onExpandCollapseClick = useCallback(() => {
        setCollapsed((collapsed) => !collapsed);
    }, []);

    const [paneWidthSetting, setPaneWidthSetting] = useSetting(location === "left" ? LeftSidePaneWidthAdjustSettingDescriptor : RightSidePaneWidthAdjustSettingDescriptor);
    const [paneHeightSetting, setPaneHeightSetting] = useSetting(location === "left" ? LeftSidePaneHeightAdjustSettingDescriptor : RightSidePaneHeightAdjustSettingDescriptor);

    // Keep setting values in refs so the composed ref callbacks below can read the latest values
    // without causing the callbacks to be recreated (which would cause unnecessary ref detach/reattach).
    const paneWidthSettingRef = useRef(paneWidthSetting);
    paneWidthSettingRef.current = paneWidthSetting;
    const paneHeightSettingRef = useRef(paneHeightSetting);
    paneHeightSettingRef.current = paneHeightSetting;

    const currentSidePanes = useMemo(() => sidePanes.filter((entry) => entry.horizontalLocation === location), [sidePanes, location]);
    const topPanes = useMemo(() => currentSidePanes.filter((entry) => entry.verticalLocation === "top"), [currentSidePanes]);
    const bottomPanes = useMemo(() => currentSidePanes.filter((entry) => entry.verticalLocation === "bottom"), [currentSidePanes]);
    const allowUndock = _CanUndockSidePaneContainer(currentSidePanes);
    const allowUndockRef = useRef(allowUndock);
    allowUndockRef.current = allowUndock;

    const getValidDockOperations = useCallback(
        (verticalLocation: VerticalLocation) => {
            const validDockOperations = new Map(dockOperations);

            // Can't re-dock to the current location.
            validDockOperations.delete(`${verticalLocation}-${location}`);

            // Full would mean there are no bottom panes, so this is also re-docking to the current location.
            validDockOperations.delete(`full-${location}`);

            // If there is only one pane left, it can't be docked to the bottom (as this would leave no top panes).
            if (currentSidePanes.length === 1) {
                validDockOperations.delete(`bottom-${location}`);
            }

            return validDockOperations;
        },
        [location, dockOperations, currentSidePanes]
    );

    const validTopDockOptions = useMemo(() => getValidDockOperations("top"), [getValidDockOperations]);
    const validBottomDockOptions = useMemo(() => getValidDockOperations("bottom"), [getValidDockOperations]);

    // Selects a default top tab (during initialization or if the selected tab is removed).
    useEffect(() => {
        if ((topSelectedTab && !topPanes.includes(topSelectedTab)) || (!topSelectedTab && topPanes.length > 0)) {
            setTopSelectedTab(topPanes[0]);
        } else if (topSelectedTab && topPanes.length === 0) {
            setTopSelectedTab(undefined);
        }
    }, [topSelectedTab, topPanes]);

    // Selects a default bottom tab (during initialization or if the selected tab is removed).
    useEffect(() => {
        if ((bottomSelectedTab && !bottomPanes.includes(bottomSelectedTab)) || (!bottomSelectedTab && bottomPanes.length > 0)) {
            setBottomSelectedTab(bottomPanes[0]);
        } else if (bottomSelectedTab && bottomPanes.length === 0) {
            setBottomSelectedTab(undefined);
        }
    }, [bottomSelectedTab, bottomPanes]);

    // Selects a tab when explicitly requested.
    useEffect(() => {
        const observer = onSelectSidePane.add((key) => {
            const topPane = topPanes.find((entry) => entry.key === key);
            if (topPane) {
                setTopSelectedTab(topPane);
                setCollapsed(false);
            }

            const bottomPane = bottomPanes.find((entry) => entry.key === key);
            if (bottomPane) {
                setBottomSelectedTab(bottomPane);
                setCollapsed(false);
            }
        });

        return () => observer.remove();
    }, [topPanes, bottomPanes, onSelectSidePane]);

    const setUndocked = useCallback(
        (undocked: boolean) => {
            if (!undocked) {
                childWindow.current?.close();
            } else if (allowUndockRef.current) {
                const paneContainer = paneContainerRef.current;
                if (!paneContainer) {
                    // It shouldn't be possible to get here and have this ref be null, but just in case,
                    // bail out of the undock operation.
                    childWindow.current?.close();
                } else {
                    // This is the extra buffer needed on top of minWidth to account for window chrome to avoid a horizontal scrollbar.
                    const widthBuffer = 4;
                    // This offsets the window's top position to account for window chrome/title bar.
                    const topOffset = 100;

                    // Create the child window with approximately the same location and size as the side pane.
                    const bounds = paneContainer.getBoundingClientRect();

                    childWindow.current?.open({
                        defaultWidth: Math.max(bounds.width, minWidth + widthBuffer),
                        defaultHeight: bounds.height - topOffset,
                        defaultTop: bounds.top + window.screenY + topOffset,
                        defaultLeft: bounds.left + window.screenX,
                        title: location === "left" ? "Left" : "Right",
                    });
                }
            }
        },
        [childWindow, location]
    );

    const expandCollapseButton = useMemo(() => {
        const expandCollapseIcon =
            location === "left" ? collapsed ? <PanelLeftExpandRegular /> : <PanelLeftContractRegular /> : collapsed ? <PanelRightExpandRegular /> : <PanelRightContractRegular />;
        const expandCollapseLabel = collapsed ? "Show Side Pane" : "Hide Side Pane";
        const paneOptionsLabel = location === "left" ? "Left side pane options" : "Right side pane options";

        const button = (
            <Tooltip content={expandCollapseLabel}>
                <Button
                    className={mergeClasses(
                        classes.paneCollapseButton,
                        toolbarMode === "compact" ? (location === "left" ? classes.paneCollapseButtonWithRightBorder : classes.paneCollapseButtonWithLeftBorder) : undefined
                    )}
                    aria-label={expandCollapseLabel}
                    size="small"
                    appearance="transparent"
                    icon={expandCollapseIcon}
                    onClick={onExpandCollapseClick}
                />
            </Tooltip>
        );

        return allowUndock ? (
            <Menu positioning="below-end">
                <MenuTrigger disableButtonEnhancement={true}>
                    {(triggerProps) => (
                        <Tooltip content={expandCollapseLabel}>
                            <SplitButton
                                className={mergeClasses(
                                    classes.paneCollapseButton,
                                    toolbarMode === "compact"
                                        ? location === "left"
                                            ? classes.paneCollapseButtonWithRightBorder
                                            : classes.paneCollapseButtonWithLeftBorder
                                        : undefined
                                )}
                                // eslint-disable-next-line @typescript-eslint/naming-convention
                                menuButton={{ ...triggerProps, "aria-label": paneOptionsLabel }}
                                // eslint-disable-next-line @typescript-eslint/naming-convention
                                primaryActionButton={{ onClick: onExpandCollapseClick, "aria-label": expandCollapseLabel }}
                                size="small"
                                appearance="transparent"
                                icon={expandCollapseIcon}
                            />
                        </Tooltip>
                    )}
                </MenuTrigger>
                <MenuPopover className={classes.collapseMenuPopover}>
                    <MenuList>
                        <MenuItem icon={<PictureInPictureEnterRegular />} onClick={() => setUndocked(true)}>
                            Undock
                        </MenuItem>
                    </MenuList>
                </MenuPopover>
            </Menu>
        ) : (
            button
        );
    }, [allowUndock, collapsed, location, onExpandCollapseClick, setUndocked, toolbarMode]);

    const createPaneTabList = useCallback(
        (
            paneComponents: SidePaneDefinition[],
            toolbarMode: "full" | "compact",
            selectedTab: SidePaneDefinition | undefined,
            setSelectedTab: (tab: SidePaneDefinition | undefined) => void,
            dockOptions: Map<DockLocation, (sidePaneKey: string) => void>
        ) => {
            return (
                <>
                    {paneComponents.length > 0 && (
                        <div className={`${classes.paneTabListDiv} ${location === "left" || toolbarMode === "compact" ? classes.paneTabListDivLeft : classes.paneTabListDivRight}`}>
                            {/* Only render the tab list if there is more than tab. It's kind of pointless to show a tab list with just one tab. */}
                            {paneComponents.length > 1 && (
                                <>
                                    <FluentToolbar
                                        className={classes.tabToolbar}
                                        checkedValues={{ selectedTab: [selectedTab?.key ?? ""] }}
                                        onCheckedValueChange={(event, data) => {
                                            const tab = paneComponents.find((entry) => entry.key === data.checkedItems[0]);
                                            setSelectedTab(tab);
                                            setCollapsed(false);
                                        }}
                                    >
                                        {paneComponents.map((entry, index) => {
                                            const isSelected = selectedTab?.key === entry.key;
                                            return (
                                                <SidePaneTab
                                                    key={entry.key}
                                                    location={location}
                                                    id={entry.key}
                                                    title={entry.title}
                                                    icon={entry.icon}
                                                    teachingMoment={entry.teachingMoment}
                                                    isSelected={isSelected && !collapsed}
                                                    isFirst={index === 0}
                                                    isLast={index === paneComponents.length - 1}
                                                    dockOptions={entry.allowDocking === false ? new Map() : dockOptions}
                                                />
                                            );
                                        })}
                                    </FluentToolbar>
                                </>
                            )}

                            {/* When the toolbar mode is "full", we add an extra button that allows the side panes to be collapsed. */}
                            {toolbarMode === "full" && (
                                <Collapse visible={!isChildWindowOpen} orientation="horizontal">
                                    {expandCollapseButton}
                                </Collapse>
                            )}
                        </div>
                    )}
                </>
            );
        },
        [location, collapsed, isChildWindowOpen, expandCollapseButton]
    );

    // This memos the TabList to make it easy for the JSX to be inserted at the top of the pane (in "compact" mode) or returned to the caller to be used in the toolbar (in "full" mode).
    const topPaneTabList = useMemo(
        () => createPaneTabList(topPanes, toolbarMode, topSelectedTab, setTopSelectedTab, validTopDockOptions),
        [createPaneTabList, topPanes, toolbarMode, topSelectedTab]
    );
    const bottomPaneTabList = useMemo(
        () => createPaneTabList(bottomPanes, "compact", bottomSelectedTab, setBottomSelectedTab, validBottomDockOptions),
        [createPaneTabList, bottomPanes, bottomSelectedTab]
    );

    // Memoize the resize onChange handlers so the Fluent hook's element ref callbacks remain stable across renders.
    // The contrib hook's returned elementRef callback transitively depends on onChange, so an inline arrow here would
    // force the composed refs below to be recreated every render, defeating the ref-stability optimization.
    const onPaneWidthChange = useCallback<NonNullable<UseResizeHandleParams["onChange"]>>(
        (_event, data) => {
            // Whenever the width is adjusted, store the value.
            setPaneWidthSetting(data.value);
        },
        [setPaneWidthSetting]
    );
    const onPaneHeightChange = useCallback<NonNullable<UseResizeHandleParams["onChange"]>>(
        (_event, data) => {
            // Whenever the height is adjusted, store the value.
            setPaneHeightSetting(data.value);
        },
        [setPaneHeightSetting]
    );

    // This manages the CSS variable that controls the width of the side pane.
    const paneWidthAdjustCSSVar = "--pane-width-adjust";
    const {
        elementRef: paneHorizontalResizeElementRef,
        handleRef: paneHorizontalResizeHandleRef,
        setValue: setPaneWidthAdjust,
    } = useResizeHandle({
        growDirection: location === "left" ? "end" : "start",
        relative: true,
        variableName: paneWidthAdjustCSSVar,
        variableTarget: "element",
        minValue: minWidth - defaultWidth,
        onChange: onPaneWidthChange,
    });

    // This manages the CSS variable that controls the height of the bottom pane.
    const paneHeightAdjustCSSVar = "--pane-height-adjust";
    const {
        elementRef: paneVerticalResizeElementRef,
        handleRef: paneVerticalResizeHandleRef,
        setValue: setPaneHeightAdjust,
    } = useResizeHandle({
        growDirection: "up",
        relative: true,
        variableName: paneHeightAdjustCSSVar,
        variableTarget: "element",
        onChange: onPaneHeightChange,
    });

    // Compose the Fluent hook's element ref callbacks with logic to apply stored settings when elements mount.
    // This is necessary because on the initial render, side pane elements may not be in the DOM yet (no panes
    // registered). The Fluent hook's setValue will silently fail when the element doesn't exist (in relative mode,
    // it measures the element before/after and reverts if unchanged, which always happens when the element is null).
    // By composing the ref callback, we ensure the stored value is applied immediately after the element mounts.
    //
    // We also set the CSS variable directly as a fallback. The hook preserves its internal currentValue across
    // re-mounts, so when (for example) the user undocks a resized pane and then re-docks it, currentValue already
    // equals the persisted setting and the hook's setValue short-circuits — but the freshly-mounted DOM node has no
    // inline CSS variable, so the pane visually reverts to the default width until the user drags. Setting the
    // variable directly closes that gap. The order is important: setValue first (handles the first-mount case where
    // currentValue starts at 0), then the direct setProperty as a redundant fallback for the no-op case.
    const composedHorizontalElementRef = useCallback(
        (node: HTMLElement | null) => {
            paneHorizontalResizeElementRef(node);
            if (node) {
                setPaneWidthAdjust(paneWidthSettingRef.current);
                node.style.setProperty(paneWidthAdjustCSSVar, `${paneWidthSettingRef.current}px`);
            }
        },
        [paneHorizontalResizeElementRef, setPaneWidthAdjust]
    );
    const composedVerticalElementRef = useCallback(
        (node: HTMLElement | null) => {
            paneVerticalResizeElementRef(node);
            if (node) {
                setPaneHeightAdjust(paneHeightSettingRef.current);
                node.style.setProperty(paneHeightAdjustCSSVar, `${paneHeightSettingRef.current}px`);
            }
        },
        [paneVerticalResizeElementRef, setPaneHeightAdjust]
    );

    // Handle external setting changes (e.g. settings reset) after elements are already mounted.
    useLayoutEffect(() => {
        setPaneWidthAdjust(paneWidthSetting);
        setPaneHeightAdjust(paneHeightSetting);
    }, [paneWidthSetting, paneHeightSetting]);

    // This effect closes the window if all panes have been removed.
    useEffect(() => {
        if (isChildWindowOpen && topPanes.length === 0 && bottomPanes.length === 0) {
            childWindow.current?.close();
        }
    }, [childWindow, isChildWindowOpen, topPanes, bottomPanes]);

    // This memoizes the pane itself, which may or may not include the tab list, depending on the toolbar mode.
    const corePane = useMemo(() => {
        return (
            <>
                {/* If toolbar mode is "compact" then the top toolbar is embedded at the top of the pane. */}
                {!collapsed &&
                    toolbarMode === "compact" &&
                    (topPanes.length > 1 || topBarItems.length > 0 || (!isChildWindowOpen && (topPanes.length > 0 || bottomPanes.length > 0))) && (
                        <>
                            <div className={classes.barDiv}>
                                {/* The tablist gets merged in with the toolbar. */}
                                {!isChildWindowOpen && location === "left" && expandCollapseButton}
                                {topPaneTabList}
                                <Toolbar location="top" components={topBarItems} />
                                {!isChildWindowOpen && location === "right" && expandCollapseButton}
                            </div>
                        </>
                    )}

                {/* Render the top pane content. */}
                {topPanes.length > 0 && (!collapsed || topPanes.some((pane) => pane.keepMounted)) && (
                    <div className={mergeClasses(classes.paneContent, bottomPanes.length > 0 && classes.splitPaneSection)}>
                        {topSelectedTab && (
                            <>
                                {!collapsed && (
                                    <PaneHeader
                                        id={topSelectedTab.key}
                                        title={topSelectedTab.title}
                                        icon={topPanes.length > 1 ? undefined : topSelectedTab.icon}
                                        dockOptions={topSelectedTab.allowDocking === false ? new Map() : validTopDockOptions}
                                    />
                                )}
                                {/* Render all panes to retain their state even when they are not selected, but only display the selected pane. */}
                                {topPanes
                                    .filter((pane) => pane.keepMounted || (!collapsed && pane.key === topSelectedTab.key))
                                    .map((pane) => (
                                        <div
                                            key={pane.key}
                                            className={mergeClasses(classes.paneContent, collapsed || pane.key !== topSelectedTab.key ? classes.unselectedPane : undefined)}
                                        >
                                            <ErrorBoundary name={pane.title}>
                                                <pane.content />
                                            </ErrorBoundary>
                                        </div>
                                    ))}
                            </>
                        )}
                    </div>
                )}

                {/* If we have both top and bottom panes, show a divider. This divider is also the resizer for the bottom pane. */}
                {!collapsed && topPanes.length > 0 && bottomPanes.length > 0 && (
                    <>
                        <Divider ref={paneVerticalResizeHandleRef} tabIndex={0} aria-label="Resize side pane height" className={classes.paneDivider} />
                        <Divider aria-hidden="true" className={classes.paneStaticDivider} />
                    </>
                )}

                {/* Render the bottom pane tablist. */}
                {!collapsed && bottomPanes.length > 1 && (
                    <>
                        <div className={classes.barDiv}>{bottomPaneTabList}</div>
                    </>
                )}

                {/* Render the bottom pane content. This is the element that can be resized vertically. */}
                {bottomPanes.length > 0 && (!collapsed || bottomPanes.some((pane) => pane.keepMounted)) && (
                    <div
                        ref={composedVerticalElementRef}
                        className={mergeClasses(classes.paneContent, classes.bottomPaneResizable, topPanes.length > 0 && classes.splitPaneSection)}
                        style={{ [BottomPaneHeightCssVar]: `clamp(200px, calc(45% + var(${paneHeightAdjustCSSVar}, 0px)), 100% - 300px)` } as CSSProperties}
                    >
                        {bottomSelectedTab && (
                            <>
                                {!collapsed && (
                                    <PaneHeader
                                        id={bottomSelectedTab.key}
                                        title={bottomSelectedTab.title}
                                        icon={bottomPanes.length > 1 ? undefined : bottomSelectedTab.icon}
                                        dockOptions={bottomSelectedTab.allowDocking === false ? new Map() : validBottomDockOptions}
                                    />
                                )}
                                {/* Render all panes to retain their state even when they are not selected, but only display the selected pane. */}
                                {bottomPanes
                                    .filter((pane) => pane.keepMounted || (!collapsed && pane.key === bottomSelectedTab.key))
                                    .map((pane) => (
                                        <div
                                            key={pane.key}
                                            className={mergeClasses(classes.paneContent, collapsed || pane.key !== bottomSelectedTab.key ? classes.unselectedPane : undefined)}
                                        >
                                            <ErrorBoundary name={pane.title}>
                                                <pane.content />
                                            </ErrorBoundary>
                                        </div>
                                    ))}
                            </>
                        )}
                    </div>
                )}

                {/* If toolbar mode is "compact" then the bottom toolbar is embedded at the bottom of the pane. */}
                {!collapsed && toolbarMode === "compact" && bottomBarItems.length > 0 && (
                    <>
                        <div className={classes.barDiv}>
                            <Toolbar location="bottom" components={bottomBarItems} />
                        </div>
                    </>
                )}
            </>
        );
    }, [
        topPanes,
        topSelectedTab,
        validTopDockOptions,
        bottomPanes,
        bottomSelectedTab,
        validBottomDockOptions,
        topBarItems,
        bottomBarItems,
        topPaneTabList,
        bottomPaneTabList,
        isChildWindowOpen,
    ]);

    const hasPanes = topPanes.length > 0 || bottomPanes.length > 0;

    useEffect(() => {
        if (isChildWindowOpen && !allowUndock) {
            childWindow.current?.close();
        }
    }, [allowUndock, isChildWindowOpen]);

    // This deals with docked vs undocked state, where undocked is rendered into a separate window via a portal.
    const pane = useMemo(() => {
        return (
            <>
                {/* If there is no window state, then we are docked, so render the resizable div and the collapse container. */}
                {!isChildWindowOpen && (
                    <div
                        ref={paneContainerRef}
                        className={mergeClasses(classes.paneOuterContainer, hasPanes && !collapsed && classes.paneOuterContainerExpanded)}
                        style={hasPanes ? undefined : { width: 0, maxWidth: 0 }}
                    >
                        {hasPanes && (
                            <div className={mergeClasses(classes.pane, location === "left" ? classes.paneLeft : classes.paneRight)}>
                                <Collapse
                                    orientation="horizontal"
                                    visible={!collapsed}
                                    unmountOnExit={allowUndock || (!topPanes.some((pane) => pane.keepMounted) && !bottomPanes.some((pane) => pane.keepMounted))}
                                >
                                    <div
                                        ref={composedHorizontalElementRef}
                                        className={classes.paneInnerContainer}
                                        style={
                                            {
                                                [PaneWidthCssVar]: `var(${ShellPaneWidthOverrideCssVar}, clamp(${minWidth}px, calc(${defaultWidth}px + var(${paneWidthAdjustCSSVar}, 0px)), 1000px))`,
                                            } as CSSProperties
                                        }
                                    >
                                        {corePane}
                                    </div>
                                </Collapse>
                                {/* This is the resizer (width) for the pane container. */}
                                <div
                                    ref={paneHorizontalResizeHandleRef}
                                    className={`${classes.resizer} ${location === "left" ? classes.resizerLeft : classes.resizerRight}`}
                                    style={{ pointerEvents: `${collapsed ? "none" : "auto"}` }}
                                />
                            </div>
                        )}
                    </div>
                )}
                <ChildWindow imperativeRef={childWindow} onOpenChange={(isOpen) => setIsChildWindowOpen(isOpen)}>
                    {corePane}
                </ChildWindow>
            </>
        );
    }, [bottomPanes, collapsed, corePane, hasPanes, isChildWindowOpen, topPanes]);

    return [topPaneTabList, pane, collapsed, setCollapsed, isChildWindowOpen, setUndocked, hasPanes] as const;
}

export function MakeShellServiceDefinition({
    leftPaneDefaultWidth = 350,
    leftPaneMinWidth = 350,
    rightPaneDefaultWidth = 350,
    rightPaneMinWidth = 350,
    leftPaneDefaultCollapsed = false,
    rightPaneDefaultCollapsed = false,
    toolbarMode = "full",
    sidePaneRemapper = undefined,
}: ShellServiceOptions = {}): ServiceDefinition<[IShellService, IRootComponentService], []> {
    return {
        friendlyName: "Shell Service",
        produces: [ShellServiceIdentity, RootComponentServiceIdentity],
        factory: () => {
            const toolbarItemCollection = new ObservableCollection<Readonly<ToolbarItemDefinition>>();
            const sidePaneCollection = new ObservableCollection<Readonly<SidePaneDefinition>>();
            const centralContentCollection = new ObservableCollection<Readonly<CentralContentDefinition>>();

            const onSelectSidePane = new Observable<string>(undefined, true);

            const onDockChanged = new Observable<{ location: HorizontalLocation; dock: boolean }>(undefined, true);
            const onCollapseChanged = new Observable<{ location: HorizontalLocation; collapsed: boolean }>();
            const leftSidePaneContainerState = {
                isPresent: false,
                isDocked: true,
                dock: () => onDockChanged.notifyObservers({ location: "left", dock: true }),
                undock: () => onDockChanged.notifyObservers({ location: "left", dock: false }),
                isCollapsed: leftPaneDefaultCollapsed,
                collapse: () => onCollapseChanged.notifyObservers({ location: "left", collapsed: true }),
                expand: () => onCollapseChanged.notifyObservers({ location: "left", collapsed: false }),
            };
            const rightSidePaneContainerState = {
                isPresent: false,
                isDocked: true,
                dock: () => onDockChanged.notifyObservers({ location: "right", dock: true }),
                undock: () => onDockChanged.notifyObservers({ location: "right", dock: false }),
                isCollapsed: rightPaneDefaultCollapsed,
                collapse: () => onCollapseChanged.notifyObservers({ location: "right", collapsed: true }),
                expand: () => onCollapseChanged.notifyObservers({ location: "right", collapsed: false }),
            };

            const rootComponent: FunctionComponent = () => {
                const classes = useStyles();

                const [sidePaneDockOverrides, setSidePaneDockOverrides] = useSetting(SidePaneDockOverridesSettingDescriptor);

                // This function returns a promise that resolves after the dock change takes effect so that
                // we can then select the re-docked pane.
                const pendingPaneReselects = useRef<string[]>([]);
                const updateSidePaneDockOverride = useCallback(
                    (key: string, horizontalLocation: HorizontalLocation, verticalLocation: VerticalLocation) => {
                        setSidePaneDockOverrides((current) => ({
                            ...current,
                            [key]: { horizontalLocation, verticalLocation },
                        }));

                        pendingPaneReselects.current.push(key);
                    },
                    [setSidePaneDockOverrides]
                );

                const toolbarItems = useOrderedObservableCollection(toolbarItemCollection);

                const sidePanes = useOrderedObservableCollection(sidePaneCollection);
                const coercedSidePaneCache = useRef(new Map<string, SidePaneDefinition>());
                const coercedSidePanes = useMemo(() => {
                    // First pass - apply overrides and respect the side pane mode.
                    const coercedSidePanes = sidePanes
                        .map((sidePaneDefinition) => {
                            let coercedSidePane = coercedSidePaneCache.current.get(sidePaneDefinition.key);
                            if (!coercedSidePane) {
                                coercedSidePane = { ...sidePaneDefinition };
                                coercedSidePaneCache.current.set(sidePaneDefinition.key, coercedSidePane);
                            }

                            const override = sidePaneDockOverrides[sidePaneDefinition.key];
                            if (override) {
                                // Override (user manually re-docked) has the highest priority.
                                coercedSidePane.horizontalLocation = override.horizontalLocation;
                                coercedSidePane.verticalLocation = override.verticalLocation;
                            } else if (sidePaneRemapper) {
                                // A side pane remapper has the next highest priority.
                                const remapping = sidePaneRemapper(sidePaneDefinition);
                                if (!remapping) {
                                    coercedSidePane = undefined;
                                } else {
                                    coercedSidePane.horizontalLocation = remapping.horizontalLocation;
                                    coercedSidePane.verticalLocation = remapping.verticalLocation;
                                }
                            } else {
                                // Otherwise use the default defined location.
                                coercedSidePane.horizontalLocation = sidePaneDefinition.horizontalLocation;
                                coercedSidePane.verticalLocation = sidePaneDefinition.verticalLocation;
                            }

                            return coercedSidePane;
                        })
                        .filter((sidePane): sidePane is SidePaneDefinition => !!sidePane);

                    // Second pass - correct any invalid state, specifically if there are only bottom panes, force them to be top panes.
                    for (const side of ["left", "right"] as const) {
                        const topPanes = coercedSidePanes.filter((entry) => entry.horizontalLocation === side && entry.verticalLocation === "top");
                        const bottomPanes = coercedSidePanes.filter((entry) => entry.horizontalLocation === side && entry.verticalLocation === "bottom");
                        if (bottomPanes.length > 0 && topPanes.length === 0) {
                            for (const pane of bottomPanes) {
                                pane.verticalLocation = "top";
                                updateSidePaneDockOverride(pane.key, side, "top");
                            }
                        }
                    }

                    // Cleanup any cached panes that are no longer present.
                    for (const key of coercedSidePaneCache.current.keys()) {
                        if (!coercedSidePanes.some((entry) => entry.key === key)) {
                            coercedSidePaneCache.current.delete(key);
                        }
                    }

                    return coercedSidePanes;
                }, [sidePanes, sidePaneDockOverrides, updateSidePaneDockOverride, sidePaneRemapper]);

                useEffect(() => {
                    for (const paneKey of pendingPaneReselects.current.splice(0)) {
                        onSelectSidePane.notifyObservers(paneKey);
                    }
                }, [coercedSidePanes]);

                const sidePaneDockOperations = useMemo(() => {
                    const sidePaneDockOperations = new Map<DockLocation, (sidePaneKey: string) => void>();
                    for (const side of ["left", "right"] as const) {
                        const currentSidePanes = coercedSidePanes.filter((entry) => entry.horizontalLocation === side);

                        const dockTop = (sidePaneKey: string) => {
                            updateSidePaneDockOverride(sidePaneKey, side, "top");
                        };
                        const dockBottom = (sidePaneKey: string) => {
                            updateSidePaneDockOverride(sidePaneKey, side, "bottom");
                        };

                        if (currentSidePanes.some((entry) => entry.verticalLocation === "bottom")) {
                            // If there are bottom panes, there must also be top panes, and so top and bottom are valid locations.
                            sidePaneDockOperations.set(`top-${side}`, dockTop);
                            sidePaneDockOperations.set(`bottom-${side}`, dockBottom);
                        } else if (currentSidePanes.length > 0) {
                            // If there are only top panes, then full and bottom are valid locations.
                            sidePaneDockOperations.set(`full-${side}`, dockTop);
                            sidePaneDockOperations.set(`bottom-${side}`, dockBottom);
                        } else {
                            // If there are no panes, then only full is a valid location.
                            sidePaneDockOperations.set(`full-${side}`, dockTop);
                        }
                    }
                    return sidePaneDockOperations;
                }, [coercedSidePanes]);

                const hasLeftPanes = coercedSidePanes.some((entry) => entry.horizontalLocation === "left");
                const hasRightPanes = coercedSidePanes.some((entry) => entry.horizontalLocation === "right");

                useEffect(() => {
                    leftSidePaneContainerState.isPresent = hasLeftPanes;
                    rightSidePaneContainerState.isPresent = hasRightPanes;

                    return () => {
                        leftSidePaneContainerState.isPresent = false;
                        rightSidePaneContainerState.isPresent = false;
                    };
                }, [hasLeftPanes, hasRightPanes]);

                // If we are in compact toolbar mode, we may need to move toolbar items from the left to the right or vice versa,
                // depending on whether there are any side panes on that side.
                const coerceToolBarItemHorizontalLocation = useMemo(
                    () => (item: Readonly<ToolbarItemDefinition>) => {
                        let horizontalLocation = item.horizontalLocation;
                        // Coercion is only needed in compact toolbar mode since there might not be a left or right pane.
                        if (toolbarMode === "compact") {
                            if (horizontalLocation === "left" && !hasLeftPanes) {
                                horizontalLocation = "right";
                            }
                            if (horizontalLocation === "right" && !hasRightPanes) {
                                horizontalLocation = "left";
                            }
                        }
                        return horizontalLocation;
                    },
                    [toolbarMode, hasLeftPanes, hasRightPanes]
                );

                const topToolBarItems = useMemo(() => toolbarItems.filter((entry) => entry.verticalLocation === "top"), [toolbarItems]);
                const bottomToolBarItems = useMemo(() => toolbarItems.filter((entry) => entry.verticalLocation === "bottom"), [toolbarItems]);

                const topBarLeftItems = useMemo(
                    () => topToolBarItems.filter((entry) => coerceToolBarItemHorizontalLocation(entry) === "left"),
                    [topToolBarItems, coerceToolBarItemHorizontalLocation]
                );
                const topBarRightItems = useMemo(
                    () => topToolBarItems.filter((entry) => coerceToolBarItemHorizontalLocation(entry) === "right"),
                    [topToolBarItems, coerceToolBarItemHorizontalLocation]
                );
                const bottomBarLeftItems = useMemo(
                    () => bottomToolBarItems.filter((entry) => coerceToolBarItemHorizontalLocation(entry) === "left"),
                    [bottomToolBarItems, coerceToolBarItemHorizontalLocation]
                );
                const bottomBarRightItems = useMemo(
                    () => bottomToolBarItems.filter((entry) => coerceToolBarItemHorizontalLocation(entry) === "right"),
                    [bottomToolBarItems, coerceToolBarItemHorizontalLocation]
                );

                const centralContents = useOrderedObservableCollection(centralContentCollection);

                const [leftPaneTabList, leftPane, leftPaneCollapsed, setLeftPaneCollapsed, leftPaneUndocked, setLeftPaneUndocked, leftPaneHasPanes] = usePane(
                    "left",
                    leftPaneDefaultWidth,
                    leftPaneMinWidth,
                    coercedSidePanes,
                    onSelectSidePane,
                    sidePaneDockOperations,
                    toolbarMode,
                    topBarLeftItems,
                    bottomBarLeftItems,
                    leftPaneDefaultCollapsed
                );

                useEffect(() => {
                    // Propagate shorter lived React component state out to longer lived service state.
                    leftSidePaneContainerState.isDocked = !leftPaneUndocked;
                }, [leftPaneUndocked]);

                useEffect(() => {
                    // Propagate shorter lived React component state out to longer lived service state.
                    leftSidePaneContainerState.isCollapsed = leftPaneCollapsed;
                }, [leftPaneCollapsed]);

                const [rightPaneTabList, rightPane, rightPaneCollapsed, setRightPaneCollapsed, rightPaneUndocked, setRightPaneUndocked, rightPaneHasPanes] = usePane(
                    "right",
                    rightPaneDefaultWidth,
                    rightPaneMinWidth,
                    coercedSidePanes,
                    onSelectSidePane,
                    sidePaneDockOperations,
                    toolbarMode,
                    topBarRightItems,
                    bottomBarRightItems,
                    rightPaneDefaultCollapsed
                );

                useEffect(() => {
                    // Propagate shorter lived React component state out to longer lived service state.
                    rightSidePaneContainerState.isDocked = !rightPaneUndocked;
                }, [rightPaneUndocked]);

                useEffect(() => {
                    // Propagate shorter lived React component state out to longer lived service state.
                    rightSidePaneContainerState.isCollapsed = rightPaneCollapsed;
                }, [rightPaneCollapsed]);

                useEffect(() => {
                    // If at the service level dock state change is requested, propagate to the React component state.
                    const observer = onDockChanged.add(({ location, dock }) => {
                        if (location === "left") {
                            setLeftPaneUndocked(!dock);
                        } else {
                            setRightPaneUndocked(!dock);
                        }
                    });

                    return () => {
                        observer.remove();
                        leftSidePaneContainerState.isDocked = true;
                        rightSidePaneContainerState.isDocked = true;
                    };
                }, [setLeftPaneUndocked, setRightPaneUndocked]);

                useEffect(() => {
                    // If at the service level collapse state change is requested, propagate to the React component state.
                    const observer = onCollapseChanged.add(({ location, collapsed }) => {
                        if (location === "left") {
                            setLeftPaneCollapsed(collapsed);
                        } else {
                            setRightPaneCollapsed(collapsed);
                        }
                    });

                    return () => {
                        observer.remove();
                        leftSidePaneContainerState.isCollapsed = false;
                        rightSidePaneContainerState.isCollapsed = false;
                    };
                }, [setLeftPaneCollapsed, setRightPaneCollapsed]);

                const openHorizontalPaneCount =
                    (leftPaneHasPanes && !leftPaneCollapsed && !leftPaneUndocked ? 1 : 0) + (rightPaneHasPanes && !rightPaneCollapsed && !rightPaneUndocked ? 1 : 0);

                return (
                    <div className={classes.mainView}>
                        {/* Only render the top toolbar if the toolbar mode is "full". Otherwise it will be embedded at the top of the side panes. */}
                        {toolbarMode === "full" && (
                            <>
                                <div className={classes.barDiv}>
                                    {leftPaneTabList}
                                    <Toolbar location="top" components={topToolBarItems} />
                                    {rightPaneTabList}
                                </div>
                            </>
                        )}

                        {/* This renders the side panes and the main/central content. */}
                        <div className={classes.verticallyCentralContent} style={{ [CompactPaneMaxWidthCssVar]: openHorizontalPaneCount > 1 ? "33cqw" : "44cqw" } as CSSProperties}>
                            {/* Render the left pane container. */}
                            {leftPane}

                            {/* Render the main/central content. */}
                            <div className={classes.centralContent} style={{ display: `var(${ShellStackedCentralContentDisplayCssVar}, flex)` }}>
                                {centralContents.map((entry) => (
                                    <ErrorBoundary key={entry.key} name={entry.key}>
                                        <entry.component />
                                    </ErrorBoundary>
                                ))}
                                {toolbarMode === "compact" && (
                                    <>
                                        <FluentFade visible={leftPaneCollapsed && leftPaneHasPanes} delay={50} duration={100} unmountOnExit>
                                            <div className={mergeClasses(classes.expandButtonContainer, classes.expandButtonContainerLeft)}>
                                                <Tooltip content="Show Side Pane">
                                                    <Button className={classes.expandButton} icon={<PanelLeftExpandRegular />} onClick={() => setLeftPaneCollapsed(false)} />
                                                </Tooltip>
                                            </div>
                                        </FluentFade>
                                        <FluentFade visible={rightPaneCollapsed && rightPaneHasPanes} delay={50} duration={100} unmountOnExit>
                                            <div className={mergeClasses(classes.expandButtonContainer, classes.expandButtonContainerRight)}>
                                                <Tooltip content="Show Side Pane">
                                                    <Button className={classes.expandButton} icon={<PanelRightExpandRegular />} onClick={() => setRightPaneCollapsed(false)} />
                                                </Tooltip>
                                            </div>
                                        </FluentFade>
                                    </>
                                )}
                            </div>

                            {/* Render the right pane container. */}
                            {rightPane}
                        </div>

                        {/* Only render the bottom toolbar if the toolbar mode is "full". Otherwise it will be embedded at the bottom of the side panes. */}
                        {toolbarMode === "full" && (
                            <>
                                <div className={classes.barDiv}>
                                    <Toolbar location="bottom" components={bottomToolBarItems} />
                                </div>
                            </>
                        )}
                    </div>
                );
            };
            rootComponent.displayName = "Shell Service Root";

            return {
                addToolbarItem: (entry) => {
                    if (!entry.component.displayName) {
                        entry.component.displayName = `${entry.key} | ${entry.verticalLocation} ${entry.horizontalLocation} bar item`;
                    }

                    return toolbarItemCollection.add(entry);
                },
                addSidePane: (entry) => {
                    if (!entry.content.displayName) {
                        entry.content.displayName = `${entry.key} | ${entry.horizontalLocation} pane`;
                    }

                    return sidePaneCollection.add(entry);
                },
                addCentralContent: (entry) => centralContentCollection.add(entry),
                get leftSidePaneContainer() {
                    return leftSidePaneContainerState.isPresent ? leftSidePaneContainerState : null;
                },
                get rightSidePaneContainer() {
                    return rightSidePaneContainerState.isPresent ? rightSidePaneContainerState : null;
                },
                onDockChanged,
                get sidePanes() {
                    return [...sidePaneCollection.items].map((sidePaneDefinition) => {
                        return {
                            key: sidePaneDefinition.key,
                            select: () => onSelectSidePane.notifyObservers(sidePaneDefinition.key),
                        };
                    });
                },
                rootComponent,
            };
        },
    };
}
