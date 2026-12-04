# Camoufox source-backed candidate

The candidate import accepts only the 508-font Windows engine from build run 46153883672. Its ZIP SHA-256 is `2d1d7713797dfeca01533a098a1d00ad312bb3d73697ca5f110381ef522fdebb`; its manifest payload SHA-256 is `ab3df58d4e089103386bd57ab6c9164d126c3745b70e5fe0cfcac85739900673`. The unsigned ZIP is distributed separately from the installer.

The new engine is installed under `engines-pinned-clean508-source-d902390`, leaving previous engine directories and profile data in place. The user must import the new ZIP to use this engine; an existing older installation is not moved or reused. Camoufox proxy launch remains blocked.

Build run 46153883672 archived a prepared source tree (SHA-256 `8a1c6a55115b255202d4c2e87818f61129fbd37799ad8c792b9b3ddc6dd8b0a6`) before the build. The synthetic Windows CI run 47259219450 verified that archive hash and all engine files, and passed storage isolation and crash-recovery checks using the engine's default flush preference. These checks do not prove lossless recovery after an immediate kill or power failure. The packaged application sets its managed flush preference to 0 for this exact engine and manifest pair; that packaged configuration requires separate Windows acceptance.

The source and engine build artifacts have limited retention. Before distributing to customers, arrange a stable source and notices distribution, review third-party terms, complete installed and upgrade acceptance on a clean Windows system, and determine the customer licensing model. This candidate is not a customer release.
