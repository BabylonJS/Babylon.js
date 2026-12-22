#if defined(GEOMETRY_NORMAL) || defined(PARALLAX) || defined(GEOMETRY_COAT_NORMAL) || defined(EMISSION_COAT_NORMAL) || defined(ANISOTROPIC) || defined(FUZZ)
	#if defined(TANGENT) && defined(NORMAL) 
		varying vTBN0: vec3f;
		varying vTBN1: vec3f;
		varying vTBN2: vec3f;
	#endif
#endif
