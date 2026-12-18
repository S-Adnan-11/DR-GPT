const test = require('node:test'), assert = require('node:assert/strict');
const withOfflineGuest = require('../plugins/withOfflineGuest');
const { guestProfile, developmentModules } = require('../scripts/guest-profile.cjs');

const configure = (profile) => withOfflineGuest({ name: 'Test', slug: 'test', android: {} }, guestProfile(profile));
const invoke = (config, modName, modResults) => config.mods.android[modName]({
  ...config, modResults, modRequest: { platform: 'android', modName, introspect: false },
});

test('supported autolinking setup is repeatable and offline release excludes development modules', async () => {
  const config = configure('guest');
  const first = await invoke(config, 'settingsGradle', { language: 'groovy', contents: 'expoAutolinking.useExpoModules()\n' });
  const second = await invoke(config, 'settingsGradle', first.modResults);
  assert.equal(first.modResults.contents, second.modResults.contents);
  assert.equal(second.modResults.contents.match(/expoAutolinking\.exclude/g).length, 1);
  for (const name of developmentModules) assert.ok(second.modResults.contents.includes(JSON.stringify(name)));
  const development = configure('guest-dev');
  const result = await invoke(development, 'settingsGradle', { language: 'groovy', contents: 'expoAutolinking.useExpoModules()\n' });
  assert.ok(result.modResults.contents.includes('expoAutolinking.exclude = []'));
});

test('native manifest disables backup and transfer without granting network or sensitive permissions', async () => {
  const config = configure('guest');
  const result = await invoke(config, 'manifest', { manifest: { $: {}, 'uses-permission': [{ $: { 'android:name': 'android.permission.INTERNET' } }], application: [{ $: {} }] } });
  const app = result.modResults.manifest.application[0].$;
  assert.equal(app['android:allowBackup'], 'false');
  assert.equal(app['android:fullBackupContent'], 'false');
  assert.equal(app['android:dataExtractionRules'], '@xml/guest_no_backup');
  assert.equal(app['android:usesCleartextTraffic'], 'false');
  const permissions = result.modResults.manifest['uses-permission'];
  for (const name of ['INTERNET', 'CAMERA', 'ACCESS_FINE_LOCATION', 'POST_NOTIFICATIONS']) assert.ok(permissions.some((permission) => permission.$['android:name'] === `android.permission.${name}` && permission.$['tools:node'] === 'remove'));
});
test('Windows native object paths and protected signing remain repeatable across prebuilds', async () => {
  for (const profile of ['guest', 'guest-dev']) {
    const config = configure(profile);
    const first = await invoke(config, 'appBuildGradle', { language: 'groovy', contents: 'android { defaultConfig { } }\n' });
    const second = await invoke(config, 'appBuildGradle', first.modResults);
    assert.equal(first.modResults.contents, second.modResults.contents);
    assert.equal(second.modResults.contents.match(/CMAKE_OBJECT_PATH_MAX=240/g).length, 1);
    assert.ok(second.modResults.contents.includes('System.getProperty("os.name").toLowerCase().contains("windows")'));
    assert.ok(second.modResults.contents.includes('if (!guestStore || !guestPassword)'));
    assert.ok(second.modResults.contents.includes('keyAlias "drgpt-test"'));
    assert.ok(second.modResults.contents.includes('release { signingConfig signingConfigs.guest }'));
    if (profile === 'guest-dev') assert.ok(second.modResults.contents.includes('debug { signingConfig signingConfigs.guest }'));
  }
});
