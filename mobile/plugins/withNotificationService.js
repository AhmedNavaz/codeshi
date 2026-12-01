// Expo config plugin that adds the iOS Notification Service Extension (CodeshiNotificationService) and a narrowly
// scoped shared Keychain access group for decrypting push alert payloads on-device (#23, #207).
const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins');

const EXTENSION_NAME = 'CodeshiNotificationService';
const KEYCHAIN_SUFFIX = 'notifications';
const EMBED_PHASE_NAME = 'Embed Foundation Extensions';

function keychainAccessGroup(bundleId) {
  return `$(AppIdentifierPrefix)${bundleId}.${KEYCHAIN_SUFFIX}`;
}

function extensionInfoPlist({ bundleVersion, buildNumber, accessGroup }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>${EXTENSION_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key>
  <string>${bundleVersion}</string>
  <key>CFBundleVersion</key>
  <string>${buildNumber}</string>
  <key>CodeshiKeychainAccessGroup</key>
  <string>${accessGroup}</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionPointIdentifier</key>
    <string>com.apple.usernotifications.service</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).NotificationService</string>
  </dict>
</dict>
</plist>
`;
}

function extensionEntitlementsPlist(accessGroup) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>keychain-access-groups</key>
  <array>
    <string>${accessGroup}</string>
  </array>
</dict>
</plist>
`;
}

function findBuildPhase(xcodeProject, buildPhaseType, targetUuid, comment) {
  const objects = xcodeProject.hash.project.objects;
  const section = objects[buildPhaseType];
  const target = xcodeProject.pbxNativeTargetSection()[targetUuid];
  if (!section || !target?.buildPhases) return null;
  const match = target.buildPhases.find(phase => (!comment || phase.comment === comment) && section[phase.value]);
  return match ? section[match.value] : null;
}

module.exports = function withNotificationService(config) {
  const bundleId = config.ios?.bundleIdentifier || 'com.codeshi.remote';
  const extensionBundleId = `${bundleId}.NotificationService`;
  const accessGroup = keychainAccessGroup(bundleId);
  const teamId = config.ios?.appleTeamId || '';
  const bundleVersion = config.version || '1.0.0';
  const buildNumber = config.ios?.buildNumber || '1';

  // 1. Add narrowly scoped Keychain access group to main app entitlements.
  config = withEntitlementsPlist(config, mod => {
    const groups = Array.isArray(mod.modResults['keychain-access-groups']) ? mod.modResults['keychain-access-groups'] : [];
    const defaultGroup = `$(AppIdentifierPrefix)${bundleId}`;
    if (!groups.includes(defaultGroup)) groups.push(defaultGroup);
    if (!groups.includes(accessGroup)) groups.push(accessGroup);
    mod.modResults['keychain-access-groups'] = groups;
    return mod;
  });

  // 2. Expose resolved Keychain access group in main app Info.plist.
  config = withInfoPlist(config, mod => {
    mod.modResults.CodeshiKeychainAccessGroup = accessGroup;
    return mod;
  });

  // 3. Write Swift source, Info.plist and entitlements into ios/CodeshiNotificationService.
  config = withDangerousMod(config, ['ios', async mod => {
    const projectRoot = mod.modRequest.projectRoot;
    const iosRoot = mod.modRequest.platformProjectRoot;
    const sourceSwift = path.join(projectRoot, 'targets', 'notification-service', 'NotificationService.swift');
    const targetDir = path.join(iosRoot, EXTENSION_NAME);
    fs.mkdirSync(targetDir, { recursive: true });
    fs.copyFileSync(sourceSwift, path.join(targetDir, 'NotificationService.swift'));
    fs.writeFileSync(path.join(targetDir, 'Info.plist'), extensionInfoPlist({ bundleVersion, buildNumber, accessGroup }));
    fs.writeFileSync(path.join(targetDir, `${EXTENSION_NAME}.entitlements`), extensionEntitlementsPlist(accessGroup));
    return mod;
  }]);

  // 4. Register and embed the app_extension target in the Xcode project (idempotent).
  config = withXcodeProject(config, mod => {
    const xcodeProject = mod.modResults;
    if (xcodeProject.pbxTargetByName(EXTENSION_NAME)) return mod;

    const mainTargetUuid = xcodeProject.getFirstTarget().uuid;
    const target = xcodeProject.addTarget(EXTENSION_NAME, 'app_extension', EXTENSION_NAME, extensionBundleId);
    const group = xcodeProject.addPbxGroup(
      ['NotificationService.swift', 'Info.plist', `${EXTENSION_NAME}.entitlements`],
      EXTENSION_NAME,
      EXTENSION_NAME
    );
    const mainGroupKey = xcodeProject.getFirstProject().firstProject.mainGroup;
    xcodeProject.addToPbxGroup(group.uuid, mainGroupKey);

    xcodeProject.addBuildPhase(
      ['NotificationService.swift'],
      'PBXSourcesBuildPhase',
      'Sources',
      target.uuid,
      'app_extension',
      EXTENSION_NAME
    );
    xcodeProject.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid, 'app_extension', EXTENSION_NAME);
    xcodeProject.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid, 'app_extension', EXTENSION_NAME);

    // Ensure target dependency so Xcode builds the extension before embedding it in the main app.
    const objects = xcodeProject.hash.project.objects;
    objects.PBXTargetDependency ||= {};
    objects.PBXContainerItemProxy ||= {};
    const mainTarget = xcodeProject.pbxNativeTargetSection()[mainTargetUuid];
    if (mainTarget) {
      mainTarget.dependencies ||= [];
      if (!mainTarget.dependencies.some(dep => objects.PBXTargetDependency[dep.value]?.target === target.uuid)) {
        xcodeProject.addTargetDependency(mainTargetUuid, [target.uuid]);
      }
    }

    // Ensure the extension .appex product is embedded once (addTarget may already create a Copy Files phase).
    const productRef = target.pbxNativeTarget?.productReference;
    const copyPhases = xcodeProject.hash.project.objects.PBXCopyFilesBuildPhase || {};
    const buildFiles = xcodeProject.pbxBuildFileSection();
    const embeddedAnywhere = Boolean(productRef && mainTarget?.buildPhases?.some(phase =>
      (copyPhases[phase.value]?.files || []).some(entry => buildFiles[entry.value]?.fileRef === productRef)
    ));
    if (!embeddedAnywhere && !findBuildPhase(xcodeProject, 'PBXCopyFilesBuildPhase', mainTargetUuid, EMBED_PHASE_NAME)) {
      xcodeProject.addBuildPhase([], 'PBXCopyFilesBuildPhase', EMBED_PHASE_NAME, mainTargetUuid, 'app_extension', '""');
    }
    const embedPhase = embeddedAnywhere ? null : findBuildPhase(xcodeProject, 'PBXCopyFilesBuildPhase', mainTargetUuid, EMBED_PHASE_NAME);
    if (embedPhase && productRef) {
      const alreadyEmbedded = embedPhase.files.some(entry => buildFiles[entry.value]?.fileRef === productRef);
      if (!alreadyEmbedded) {
        const buildFileUuid = xcodeProject.generateUuid();
        const productName = `${EXTENSION_NAME}.appex`;
        buildFiles[buildFileUuid] = {
          isa: 'PBXBuildFile',
          fileRef: productRef,
          fileRef_comment: productName,
          settings: { ATTRIBUTES: ['RemoveHeadersOnCopy'] },
        };
        buildFiles[`${buildFileUuid}_comment`] = `${productName} in ${EMBED_PHASE_NAME}`;
        embedPhase.files.push({
          value: buildFileUuid,
          comment: `${productName} in ${EMBED_PHASE_NAME}`,
        });
      }
    }

    const configurations = xcodeProject.pbxXCBuildConfigurationSection();
    for (const key of Object.keys(configurations)) {
      const item = configurations[key];
      if (!item || typeof item !== 'object' || !item.buildSettings) continue;
      if (item.buildSettings.PRODUCT_NAME === `"${EXTENSION_NAME}"` || item.buildSettings.PRODUCT_NAME === EXTENSION_NAME) {
        Object.assign(item.buildSettings, {
          CLANG_ENABLE_MODULES: 'YES',
          CODE_SIGN_ENTITLEMENTS: `${EXTENSION_NAME}/${EXTENSION_NAME}.entitlements`,
          CODE_SIGN_STYLE: 'Automatic',
          CURRENT_PROJECT_VERSION: buildNumber,
          ...(teamId ? { DEVELOPMENT_TEAM: teamId } : {}),
          GENERATE_INFOPLIST_FILE: 'NO',
          INFOPLIST_FILE: `${EXTENSION_NAME}/Info.plist`,
          IPHONEOS_DEPLOYMENT_TARGET: '16.0',
          MARKETING_VERSION: bundleVersion,
          PRODUCT_BUNDLE_IDENTIFIER: `"${extensionBundleId}"`,
          SKIP_INSTALL: 'YES',
          SWIFT_VERSION: '5.0',
          TARGETED_DEVICE_FAMILY: '"1"',
        });
      }
    }
    return mod;
  });

  return config;
};
