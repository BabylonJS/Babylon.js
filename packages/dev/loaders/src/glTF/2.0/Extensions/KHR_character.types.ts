export {};

declare module "../../glTFFileLoader" {
    // eslint-disable-next-line jsdoc/require-jsdoc, @typescript-eslint/naming-convention
    export interface GLTFLoaderExtensionOptions {
        /**
         * Defines options for the KHR_character extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character"]: {};
        /**
         * Defines options for the KHR_character_skeleton_mapping extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_skeleton_mapping"]: {};
        /**
         * Defines options for the KHR_character_reference_pose extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_reference_pose"]: {};
        /**
         * Defines options for the KHR_character_expression extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_expression"]: Partial<{
            /**
             * Defines a callback that is called with the expression controller once the asset is ready.
             */
            onLoaded: (controller: any) => void;
        }>;
        /**
         * Defines options for the KHR_character_expression_morphtarget extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_expression_morphtarget"]: {};
        /**
         * Defines options for the KHR_character_expression_joint extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_expression_joint"]: {};
        /**
         * Defines options for the KHR_character_expression_texture_transform extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_expression_texture_transform"]: {};
        /**
         * Defines options for the KHR_character_expression_suppression extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_expression_suppression"]: {};
        /**
         * Defines options for the KHR_character_expression_mapping extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_character_expression_mapping"]: {};
        /**
         * Defines options for the KHR_node_visibility_hint extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_node_visibility_hint"]: {};
        /**
         * Defines options for the KHR_mesh_primitive_visibility_hint extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_mesh_primitive_visibility_hint"]: {};
        /**
         * Defines options for the KHR_node_camera_hint extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_node_camera_hint"]: {};
        /**
         * Defines options for the KHR_node_lookat_target extension.
         */
        // NOTE: Don't use NAME here as it will break the UMD type declarations.
        ["KHR_node_lookat_target"]: {};
    }
}
