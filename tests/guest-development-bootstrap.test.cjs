const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { transformSync } = require('@babel/core');
const { createRequire } = require('node:module');
const { resolve } = createRequire(require.resolve('metro'))('metro-resolver');
const { getDefaultConfig } = require('expo/metro-config');
const { guestProfile } = require('../scripts/guest-profile.cjs');
const policy = require('../src/guest/policy'), development = require('../src/guest/development');
const filename = path.resolve(__dirname, '../src/guest/installIsolation.js');
const code = transformSync(fs.readFileSync(filename, 'utf8'), {
  filename, babelrc: false, configFile: false,
  plugins: [require.resolve('@babel/plugin-transform-modules-commonjs')],
}).code;

function runtimeFile(platform) {
  const { resolver } = getDefaultConfig(path.resolve(__dirname, '..'));
  return resolve({
    originModulePath: filename, sourceExts: resolver.sourceExts,
    assetExts: new Set(resolver.assetExts), preferNativePlatform: platform !== 'web',
    getPackageForModule: () => null,
    fileSystemLookup(file) {
      if (!fs.existsSync(file)) return { exists: false };
      return { exists: true, type: fs.statSync(file).isDirectory() ? 'd' : 'f', realPath: file };
    },
  }, './initializeRuntime', platform).filePath;
}

function bootstrap(configuration, debug = true, platform = 'android') {
  const calls = [], notices = [], linking = {};
  // Web supplies these before the entry runs. Native installs them lazily.
  const transports = {
    fetch: async (...args) => { calls.push(['fetch', ...args]); return { ok: true }; },
    XMLHttpRequest: class { open(...args) { calls.push(['xhr', ...args]); } },
    WebSocket: class { constructor(...args) { calls.push(['socket', ...args]); } },
  };
  const target = platform === 'web' ? { ...transports } : {};
  let initialized = false;
  const imports = {
    'react-native': { Linking: linking, Alert: { alert: (...args) => notices.push(args) } },
    'expo-constants': { __esModule: true, default: { expoConfig: { extra: { guest: configuration } } } },
    './policy': policy, './development': development,
  };
  const load = (name) => {
    if (name === './initializeRuntime') {
      const module = { exports: {} }, runtime = runtimeFile(platform);
      vm.runInNewContext(fs.readFileSync(runtime, 'utf8'), { module, require: load }, { filename: runtime });
      return module.exports;
    }
    if (name === 'react-native/Libraries/Core/InitializeCore') {
      assert.notEqual(platform, 'web', 'Web must not import native core');
      initialized = true;
      // Native startup may reach the entry module before these lazy globals exist.
      for (const [name, value] of Object.entries(transports)) Object.defineProperty(target, name, { configurable: true, get: () => value });
      return;
    }
    assert.ok(Object.prototype.hasOwnProperty.call(imports, name), name);
    return imports[name];
  };
  vm.runInNewContext(code, { exports: {}, globalThis: target, __DEV__: debug, require: load }, { filename });
  return { target, calls, notices, linking, initialized };
}

test('native development initializes missing transport globals before installing Metro restrictions', async () => {
  const config = guestProfile('guest-dev').runtime;
  const { target, calls, notices, linking, initialized } = bootstrap(config);
  assert.equal(initialized, true);
  await target.fetch(config.metroOrigin + '/status');
  new target.XMLHttpRequest().open('POST', config.metroOrigin + '/symbolicate');
  new target.WebSocket(config.metroOrigin.replace('http:', 'ws:') + '/hot');
  assert.equal(calls.length, 3);
  await assert.rejects(target.fetch('https://example.invalid'), /configured private Metro/);
  assert.throws(() => new target.XMLHttpRequest().open('GET', 'https://example.invalid'), /configured private Metro/);
  assert.throws(() => new target.WebSocket('ws://example.invalid/hot'), /configured private Metro/);
  await linking.openURL('tel:112'); assert.equal(notices.length, 1);
  assert.equal(Object.getOwnPropertyDescriptor(target, 'fetch').configurable, false);
});

test('Metro resolves browser and native initialization separately', () => {
  assert.equal(path.basename(runtimeFile('web')), 'initializeRuntime.js');
  for (const platform of ['android', 'ios']) assert.equal(path.basename(runtimeFile(platform)), 'initializeRuntime.native.js');
});

test('web uses browser transports for the Metro guard without native initialization', async () => {
  const config = guestProfile('guest-dev').runtime;
  const { target, calls, initialized } = bootstrap(config, true, 'web');
  assert.equal(initialized, false);
  await target.fetch(config.metroOrigin + '/status');
  new target.XMLHttpRequest().open('POST', config.metroOrigin + '/symbolicate');
  new target.WebSocket(config.metroOrigin + '/hot');
  assert.equal(calls.length, 3);
  await assert.rejects(target.fetch('https://example.invalid'), /configured private Metro/);
  assert.throws(() => new target.WebSocket('ws://example.invalid/hot'), /configured private Metro/);
});

test('offline, invalid and non-debug entry paths install denial without initializing native transports', async () => {
  for (const [config, debug] of [[guestProfile('guest').runtime, false], [{}, true], [guestProfile('guest-dev').runtime, false]]) {
    const { target, calls, initialized } = bootstrap(config, debug);
    assert.equal(initialized, false);
    await assert.rejects(target.fetch('http://127.0.0.1:8081/status'), /Network access is disabled/);
    assert.throws(() => new target.XMLHttpRequest().open('GET', 'http://127.0.0.1:8081/status'), /Network access is disabled/);
    assert.throws(() => new target.WebSocket('ws://127.0.0.1:8081/hot'), /Network access is disabled/);
    assert.deepEqual(calls, []);
  }
});

test('web review denies network access and external actions without native initialization', async () => {
  for (const [config, debug] of [[guestProfile('guest').runtime, false], [{}, true], [guestProfile('guest-dev').runtime, false]]) {
    const { target, calls, notices, linking, initialized } = bootstrap(config, debug, 'web');
    assert.equal(initialized, false);
    await assert.rejects(target.fetch('https://example.invalid'), /Network access is disabled/);
    assert.throws(() => new target.XMLHttpRequest().open('GET', '/status'), /Network access is disabled/);
    assert.throws(() => new target.WebSocket('ws://127.0.0.1:8081/hot'), /Network access is disabled/);
    await linking.openURL('https://example.invalid');
    assert.equal(notices.length, 1);
    assert.deepEqual(calls, []);
  }
});
