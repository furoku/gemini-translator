import './model-policy.js';
import './background.js';

const policy = globalThis.GeminiTranslatorModelPolicy;
globalThis.__gxModelMigrationReady = Promise.resolve()
  .then(() => policy?.migrateLocalStorage?.(chrome.storage.local))
  .catch((error) => {
    console.warn('[Gemini Translator] model migration failed', error);
  });
