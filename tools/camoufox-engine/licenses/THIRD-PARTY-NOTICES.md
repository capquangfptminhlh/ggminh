# Camoufox 156.0.1 (LHM Build) — Third-Party & Open-Source Notices

This package distributes a custom build of **Camoufox** (based on Mozilla Firefox `FIREFOX_156_0_1_RELEASE` and `daijro/camoufox` commit `7a4ac0d4dca2dfdeb277f521824a26efb0b6a7b6`), patched with LHM's localStorage flush patch (`zz-lhm-localstorage-flush.patch`) and bundled with 508 verified open-source fonts.

## 1. Mozilla Firefox and Camoufox

- Executable and core Gecko/XUL binaries (`camoufox.exe`, `xul.dll`, `nss3.dll`, `freebl3.dll`, `softokn3.dll`, `lgpllibs.dll`, `gkcodecs.dll`, `mozglue.dll`, `mozavcodec.dll`, `mozavutil.dll`, `mozinference.dll`, `AccessibleMarshal.dll`, `InstallationDirLayout.dll`, `notificationserver.dll`, `nmhproxy.exe`, `plugin-container.exe`, `private_browsing.exe`, `desktop-launcher/desktop-launcher.exe`, `gmp-clearkey/0.1/clearkey.dll`) and `omni.ja` / `browser/omni.ja` include Mozilla and third-party code. See `MPL-2.0.txt` and the embedded notices for licenses by component.
- See `CAMOUFOX-MPL2-NOTICE.md` for exact source code locations, patches, build provenance, and corresponding source archive details.

## 2. Embedded Firefox Third-Party Notices

Selected upstream notices from Firefox/Camoufox archives are reproduced verbatim under `embedded-notices/`:
- `embedded-notices/omni.ja/chrome/toolkit/content/global/license.html` (Firefox `about:license`)
- `embedded-notices/browser_omni.ja/chrome/browser/content/browser/license.html`
- `embedded-notices/omni.ja/chrome/toolkit/content/mozapps/extensions/OpenH264-license.txt` (Cisco OpenH264 BSD-style notice)
- `embedded-notices/omni.ja/chrome/toolkit/res/normandy/vendor/LICENSE_THIRDPARTY`
- `embedded-notices/omni.ja/chrome/juggler/content/input/cursory/LICENSE` and `NOTICE`
- `embedded-notices/omni.ja/chrome/pdfjs/content/web/cmaps/LICENSE`
- `embedded-notices/omni.ja/chrome/pdfjs/content/web/standard_fonts/LICENSE_FOXIT` and `LICENSE_LIBERATION`
- **ANGLE** (`libEGL.dll`, `libGLESv2.dll`): Copyright (C) 2015 Google Inc. / The ANGLE Project Authors (see `license.html`).

## 3. Bundled Fonts (508 Verified Font Files)

All 192 unverified/unmatched fonts from upstream bundles were excluded. Each of the 508 retained font files under `fonts/` matches byte-for-byte with its upstream repository commit and license document recorded in `font-source-and-license-index.json` and stored in `verified-source-documents/`:
- `google/fonts` (332 files): SIL Open Font License 1.1 (`OFL.txt`) and Apache License 2.0 (`apache/robotoslab/LICENSE.txt`)
- `notofonts/noto-fonts` (87 files) & `notofonts/noto-cjk` (2 files): SIL Open Font License 1.1
- `be5invis/Iosevka` (54 files): SIL Open Font License 1.1 (`LICENSE.md`, blob `3efe1ab581a2756d4802386cabd38ee75f3ae26f`)
- `stipub/stixfonts` (29 files): SIL Open Font License 1.1 / STIX Font License 2010 (`STIX Font License 2010.pdf`)
- `googlefonts/tinos` (4 files): SIL Open Font License 1.1 (`OFL.txt`, blob `e91137c77e543b84502bc37822aadff61b2de4e8`)

Under SIL OFL 1.1, bundled fonts may not be sold by themselves and derivatives may not use Reserved Font Names. Copies of the 89 referenced license documents are shipped in `verified-source-documents/`. The root Noto license is provided for all 87 `notofonts/noto-fonts` entries.

## 4. FFmpeg and LGPL components

`mozavcodec.dll` and `mozavutil.dll` come from Firefox's FFVPX build. The prepared source archive includes the `media/ffvpx` source and configuration, including `COPYING.LGPLv2.1` and `COPYING.LGPLv3`. `about:license#lgpl` and `about:license#lgpl-3.0` identify LGPL components, including components in `lgpllibs.dll`. Review the applicable redistribution conditions for the built configuration together with these notices.

- [Firefox 156.0.1 FFVPX source and license files](https://github.com/mozilla-firefox/firefox/tree/FIREFOX_156_0_1_RELEASE/media/ffvpx)
- [FFmpeg licensing information](https://ffmpeg.org/legal.html)

## 5. Windows runtime and toolchain components

The exact binary hashes are listed in `binaries-inventory.json`. The embedded `license.html` lists additional terms and notices by component.

- **Visual C++ runtime.** `concrt140.dll`, `msvcp140*.dll`, `vccorlib140.dll` and `vcruntime140*.dll` came from the x64 Microsoft.VC145.CRT REDIST directory for MSVC 14.51.36231 in build run 46153883672. See `about:license#directx` and verify that the distributor is covered by the applicable Visual Studio terms. [Microsoft Visual Studio 2026 redistribution list](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution)
- **Windows App SDK.** `CoreMessagingXP.dll`, `marshal.dll`, `Microsoft.InputStateManager.dll`, `Microsoft.Internal.FrameworkUdk.dll`, `Microsoft.UI.*.dll` and `Microsoft.WindowsAppRuntime*.dll` come from the x64 Windows App Runtime 2.2.0 redistributable MSIX. The ten files match the vendor MSIX byte counts and SHA-256 digests. See `about:license#mit`. The official NuGet package contains the same x64 MSIX and supplies `winappsdk-2.2.0-license.txt` and `winappsdk-2.2.0-NOTICE.txt`, copied in `verified-source-documents/`. Review the package terms for the separate engine ZIP. [Mozilla's pinned fetch definition](https://github.com/mozilla-firefox/firefox/blob/FIREFOX_156_0_1_RELEASE/taskcluster/kinds/fetch/toolchains.yml#L917) · [Microsoft Windows App SDK Runtime 2.2.0 package terms](https://www.nuget.org/packages/Microsoft.WindowsAppSDK.Runtime/2.2.0/License)
- **DirectX Shader Compiler.** `dxcompiler.dll` comes from Mozilla's DXC toolchain at `9c26d96149925760ca86cd43610d9d32b6ec70c2`. See `about:license#llvm`, `about:license#dxcompiler-deps` and the copies of `dxc-LICENSE.TXT` and `dxc-ThirdPartyNotices.txt` in `verified-source-documents/`. [Pinned DXC license](https://github.com/FirefoxGraphics/DirectXShaderCompiler/blob/9c26d96149925760ca86cd43610d9d32b6ec70c2/LICENSE.TXT) and [DXC third-party notices](https://github.com/FirefoxGraphics/DirectXShaderCompiler/blob/9c26d96149925760ca86cd43610d9d32b6ec70c2/ThirdPartyNotices.txt).
- **ONNX Runtime.** `onnxruntime.dll` is a separate Mozilla toolchain artifact. The embedded `about:license#mit` includes this file. Mozilla pins ONNX Runtime revision `89f8206ba4f1c22c39e0297fb55272e8ce8cd7d0`. The pinned revision is available in the Intel mirror referenced by Mozilla. Copies of `onnxruntime-LICENSE.txt` and `onnxruntime-ThirdPartyNotices.txt` are in `verified-source-documents/`. [Mozilla mirror change](https://github.com/mozilla-firefox/firefox/commit/5fa50a668ac5) · [Mozilla's pinned ONNX fetch definition](https://github.com/mozilla-firefox/firefox/blob/FIREFOX_156_0_1_RELEASE/taskcluster/kinds/fetch/onnxruntime.yml#L5)
