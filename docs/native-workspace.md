# Native workspace

The guest runtime uses Expo 58.1.3, React Native 0.88.2 and React 19.3.0 with the matching Expo packages. Use the pinned Node version and lockfile. Native changes require rebuilding the development client. The school application remains recoverable from its existing history; its unused service and backend packages are outside the active guest dependency set.

The matching Android build uses compile SDK 37, target SDK 36, build-tools 37 and NDK 27.1 with Java 17. Native development initializes the supported `react-native/setup-env` entry before installing its transport restrictions. Normal web export resolves the browser helper instead. SDK 58's autolinking setup keeps development modules out of the offline release profile.

Windows builds set CMake's object-path limit to 240 so generated source paths are shortened with CMake's hashing scheme. The standalone script reads locked package metadata with the pinned Node runtime, avoiding PowerShell's empty JSON property-name limitation.

`createNativeWorkspaceAdapter({ validate, dataMode: 'synthetic' })` provides `read`, `write`, `close` and `importSnapshotIfEmpty`. Pass the domain workspace validator. Data mode defaults to disabled, and only records explicitly marked fictional can be written. The browser implementation does not provide native encryption; use the separate fictional browser adapter for visual review.

The Android adapter keeps a random 256-bit database key in SecureStore and checks `PRAGMA cipher_version` before applying it. Missing encryption, a missing key for an existing database, unreadable content and newer schema versions prevent writes. It never replaces an existing unreadable database or deletes legacy saved IDs. Application backups and device transfers are excluded in the Android configuration.

All queries use one private connection per adapter and a shared serialized queue. Record data uses bound SQL parameters. The fixed-length generated hexadecimal key is the only value interpolated into a PRAGMA. Writes and imports require transactional readback. `importSnapshotIfEmpty` accepts an already converted fictional snapshot; callers retain the original legacy input and own ID mapping. Snapshots are bounded to 1 MiB.

`encryptionVerified` starts false and becomes true only after the actual native connection passes its cipher, key and schema checks. Source tests use a labelled SQLite fixture to check failure paths, binding, rollback and import behavior. They do not prove Android encryption, protected-key behavior, backup handling or process-death recovery. Those checks require the rebuilt application on an Android target, including database/WAL/journal inspection and key-loss recovery.

Compiling the SQLite and SecureStore libraries establishes build compatibility, not application or storage acceptance. The selected SQLite package builds SQLCipher with its declared OpenSSL 3.3.2 dependency. Native dependency review is separate from npm audit; later upstream OpenSSL advisories and supported replacement options must be resolved for the enabled candidate. Personal data mode remains disabled. Do not silently force a different native cryptography dependency without compatibility and artifact checks.

Reference: [Expo SQLite](https://docs.expo.dev/versions/v58.0.0/sdk/sqlite/), [Expo SecureStore](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/), [Android backup rules](https://developer.android.com/identity/data/autobackup).
