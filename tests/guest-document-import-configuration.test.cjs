const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { parseStringPromise } = require('xml2js');
const moduleRoot = path.resolve(__dirname, '../modules/drgpt-document-import/android');
test('the PDF worker has isolated non-exported identity with no module permissions or automatic ML Kit init', async () => {
  const parsed = await parseStringPromise(fs.readFileSync(path.join(moduleRoot, 'src/main/AndroidManifest.xml'), 'utf8'));
  assert.equal(parsed.manifest['uses-permission'], undefined);
  const app = parsed.manifest.application[0], service = app.service.find((entry) => entry.$['android:name'] === 'com.drgpt.documents.IsolatedPdfService').$;
  assert.equal(service['android:exported'], 'false'); assert.equal(service['android:isolatedProcess'], 'true'); assert.equal(service['android:process'], ':document_pdf');
  const copy = app.service.find((entry) => entry.$['android:name'] === 'com.drgpt.documents.DocumentCopyService').$;
  assert.equal(app.service.length, 2);
  assert.equal(copy['android:exported'], 'false'); assert.equal(copy['android:isolatedProcess'], undefined); assert.equal(copy['android:process'], ':document_copy');
  assert.equal(app.provider.find((provider) => provider.$['android:name'] === 'com.google.mlkit.common.internal.MlKitInitProvider').$['tools:node'], 'remove');
});
test('the Android dependency is bundled OCR and the runtime qualification gate stays closed', () => {
  const gradle = fs.readFileSync(path.join(moduleRoot, 'build.gradle'), 'utf8'), source = fs.readFileSync(path.join(moduleRoot, 'src/main/java/com/drgpt/documents/DocumentImportModule.kt'), 'utf8');
  assert.match(gradle, /implementation 'com\.google\.mlkit:text-recognition:16\.0\.1'/);
  assert.doesNotMatch(gradle, /play-services-mlkit-text-recognition/);
  assert.match(source, /private val ocrQualified = false/);
  assert.match(source, /require\(ocrQualified && offlineProfile\(\)/);
});
