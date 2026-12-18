import * as SQLite from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
const { createEncryptedWorkspace } = require('./encryptedWorkspace');

export function createNativeWorkspace({ validate, dataMode = 'disabled' }) {
  return createEncryptedWorkspace({
    sqlite: SQLite, validate, dataMode,
    databaseExists: (name) => new File(SQLite.defaultDatabaseDirectory, name).exists,
    randomKey: async () => Array.from(await Crypto.getRandomBytesAsync(32), (value) => value.toString(16).padStart(2, '0')).join(''),
    keys: {
      get: (name) => SecureStore.getItemAsync(name),
      set: (name, value) => SecureStore.setItemAsync(name, value, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
    },
  });
}

export function createNativeWorkspaceAdapter(options) {
  const storage = createNativeWorkspace(options);
  return {
    syntheticOnly: true, persistence: 'encrypted-fictional',
    get encryptionVerified() { return storage.encryptionVerified; },
    read: storage.load, write: storage.commit, close: storage.close,
    importSnapshotIfEmpty: storage.importSnapshotIfEmpty,
  };
}
