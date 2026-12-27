const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const { addMetaDataItemToMainApplication, getMainApplicationOrThrow } = AndroidConfig.Manifest;

const META_DATA = {
  // The native alert code of a hub build takes only sealed messages.
  "t3.fork.hub": "true",
  // Without this line, Google Play services show a clear message without a call to the app.
  firebase_messaging_notification_delegation_enabled: "false",
};

module.exports = (config) =>
  withAndroidManifest(config, (next) => {
    const application = getMainApplicationOrThrow(next.modResults);
    Object.entries(META_DATA).forEach(([name, value]) =>
      addMetaDataItemToMainApplication(application, name, value),
    );
    return next;
  });
