// Native encryption is unavailable in shared-browser review.
export function createNativeWorkspace() {
  const unavailable = () => Promise.reject(new Error('native-encryption-unavailable'));
  return { load: unavailable, commit: unavailable, close: async () => {} };
}

export function createNativeWorkspaceAdapter() {
  const storage = createNativeWorkspace();
  return { syntheticOnly: true, persistence: 'session', encryptionVerified: false, read: storage.load, write: storage.commit, close: storage.close };
}
