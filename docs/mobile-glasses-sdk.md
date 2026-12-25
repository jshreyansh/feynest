# Meta glasses SDK files

The iPhone app's glasses module uses Meta's Wearables Device Access Toolkit
1.2.0. Its terms cover shipping it inside an app, not republishing the files,
so they aren't in this repository.

You only need them to build the iPhone app with glasses support. Without them,
set `FEYNEST_DISABLE_META_DAT=1` for both Expo prebuild and CocoaPods.

1. Accept Meta's terms: https://wearables.developer.meta.com/terms
2. Get release 1.2.0 from https://github.com/facebook/meta-wearables-dat-ios
3. Put `MWDATCore.xcframework` and `MWDATCamera.xcframework` in
   `mobile/app/modules/feynest-glasses/ios/Frameworks/`.

Don't edit the files in the glasses module just to document this: they are part
of the iPhone update fingerprint, and changing them strands installed builds.
