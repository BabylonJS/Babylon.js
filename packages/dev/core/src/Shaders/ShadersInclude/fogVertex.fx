#ifdef FOG
#ifdef MULTIVIEW_EYE_LAYER
vFogDistance = (sceneEyeView * worldPos).xyz;
#else
vFogDistance = (view * worldPos).xyz;
#endif
#endif