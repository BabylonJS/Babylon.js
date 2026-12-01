#ifdef FOG
#ifdef SCENE_EYE_DATA
vFogDistance = (sceneEyeView * worldPos).xyz;
#else
vFogDistance = (view * worldPos).xyz;
#endif
#endif