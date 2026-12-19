# Local document import

`modules/drgpt-document-import` is an Android local Expo module for bounded photo/PDF processing. SDK 58 discovers it through the standard `modules/` directory. Native changes require a rebuilt application/development client. The shared/browser platform returns unavailable rather than simulating native extraction.

The OCR qualification gate is closed in native code. `offlineOCR` remains false even when the module is compiled and installed. Do not enable it until actual Android evidence covers OCR accuracy/recovery, resources, cancellation, private-file cleanup and the SDK's data flow. The installed module can separately report whether its PDF service has the expected non-exported isolated-process manifest configuration.

The selected OCR dependency is Google's bundled Latin model, `com.google.mlkit:text-recognition:16.0.1`. It is not the Play Services downloaded-model variant. The automatic ML Kit initialization provider is removed. Recognition also requires an application without the `INTERNET` permission, but that restriction alone does not establish zero egress: Google documents SDK metrics and possible transport paths must still be reviewed and measured, including cross-process services. No guessed analytics switch or reflective internal API is used.

`src/platform/documents` exposes the existing document-review platform interface. Handles and page identifiers are opaque and owned by one adapter instance. A synchronous native request reservation preserves cancellation before asynchronous file opening begins. Native MIME recognition uses byte signatures; caller-supplied names and MIME values are not trusted. File URIs are restricted to the application's cache, while selected content URIs use their Android read access. Gallery/provider originals are never deleted. URI opening/copying happens on a worker in the non-exported `:document_copy` process. That process shares the application UID to retain the selected URI read grant; it is a cancellation boundary, not a sandbox for parsing PDFs. A main-loop watchdog and cancellation terminate only that companion process, including when a provider stalls open/read/close. There is one operation per worker process and no automatic retry.

The native session bounds are 10 MiB input, ten PDF pages, four megapixels per rendered page, one page in flight, 16,000 extracted characters and a 20-second session deadline. Input copies and raw page buffers use opaque filenames in app no-backup storage. No document text, file path or parser exception body is logged or returned as diagnostics. Startup cleanup targets only this module's generated UUID filename pattern and blocks new imports if an owned file cannot be removed. Runtime deletion failures retain session/request ownership; a page is cleared only after its file is confirmed absent. No recursive deletion or secure-erasure claim is made.

Untrusted PDF inspection/rendering takes place on a worker thread in a non-exported `isolatedProcess` service. The parent passes a read-only input descriptor and a pipe write end. The renderer never receives a write descriptor for a parent-owned file. It passes neither application-private paths nor large Binder bitmaps. A fixed header supplies dimensions/page count; the parent validates positive dimensions, checked pixel/byte bounds and exact ARGB length before accepting the page. Extra bytes, short streams and malformed headers fail closed. Only the parent writes its bounded private output file. The parent does not decode an encoded image controlled by the PDF worker.

Both worker types stream through pipes drained on the parent's single non-main worker. Polling checks cancellation/deadlines at intervals of at most 100ms; Binder callbacks remain on the main loop. The parent closes its local pipe writer immediately after dispatch so EOF can be observed. After complete reply/EOF or cancellation, it removes its service binding before requesting termination, preventing an automatic idle service rebind. Each service kills only its own expected worker process when unbound, cancelled or at its watchdog deadline. The parent requires the matching reply and observed Binder death before accepting output, and retains unavailable ownership if a dispatched worker's termination cannot be established. A successfully unbound run that was never dispatched has no provider job or transferred descriptors to retain. Each termination check waits at most one second; an unknown dispatched termination is not permission to start another job. This lifecycle and the real URI-grant behavior still require Android execution. Pages, renderer objects and descriptors close on normal/error paths.

Photo decoding applies orientation and bounded sampling locally. Recognition returns untrusted text without a confidence percentage or medical interpretation. Existing review/edit/selected-excerpt confirmation remains responsible for checking numbers, units, comparators, reference ranges and identifiers. No OCR output can directly create reminders, prescriptions or other actions.

Cancellation rejects pending native results once and marks the session invalid. Late results cannot revive a cancelled handle. Provider stalls are confined to the companion process rather than the parent executor; actual watchdog termination, subsequent-import recovery, startup effects, process death and private-file deletion still must be qualified on Android before activation. A source build or manifest check does not establish runtime isolation, offline operation, memory use, numeric fidelity or deletion behavior.

Source checks use the pinned Node runtime:

```sh
npm run test:guest
```

Within the project's configured native build environment, the library checks are:

```sh
./gradlew :drgpt-document-import:assembleRelease :drgpt-document-import:testDebugUnitTest
```

The JVM tests exercise pure bounded I/O/signature and fixed-header/payload validation, including oversized, short, extra and cancelled streams. They are host tests, not Android execution or real pipe/provider/renderer tests. Keep the existing protected application signing configuration intact; library qualification is not an APK or a distribution artifact.

References: [ML Kit Android text recognition](https://developers.google.com/ml-kit/vision/text-recognition/v2/android), [ML Kit data disclosure](https://developers.google.com/ml-kit/android-data-disclosure), [ML Kit terms](https://developers.google.com/ml-kit/terms), [Android PdfRenderer](https://developer.android.com/reference/android/graphics/pdf/PdfRenderer), [Expo module API](https://docs.expo.dev/modules/module-api/).
