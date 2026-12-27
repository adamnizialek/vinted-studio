// Publiczne API warstwy danych. Implementacja jest podzielona na moduły tematyczne;
// ten plik tylko je re-eksportuje, żeby importy `@/db/db` działały bez zmian.
//
//   schema.ts   — klasa Dexie (wersje/migracje), instancja `db`, DEFAULT_SETTINGS
//   writes.ts   — zapisy użytkownika (outbox) i ścieżka synchronizacji (applyRemote*)
//   settings.ts — odczyt/zapis/migracja ustawień
//   cascades.ts — kaskadowe usuwanie produktu, modelki i modelu (Design) + „Cofnij”
//   designs.ts  — łączenie produktów w model, dołączanie, rozmiary, rozłączanie
//   imports.ts  — import sprzedaży, kosztów promocji i magazynu (CSV/XLSX/zrzut)
//   backup.ts   — eksport/import kopii zapasowej i czyszczenie danych

export {
  type OutboxEntry,
  type SyncMeta,
  type BlobUpload,
  VintedStudioDB,
  db,
  SCHEMA_VERSION,
  DEFAULT_SETTINGS,
} from './schema'
export {
  putEntity,
  patchEntity,
  deleteEntity,
  applyRemoteUpsert,
  applyRemoteUpsertAny,
  applyRemoteDelete,
  SYNC_TABLE_MAP,
} from './writes'
export { migrateSettings, getSettings, saveSettings } from './settings'
export {
  deleteProductCascade,
  deleteModelCascade,
  deleteDesignCascade,
  restoreDeleted,
  DELETE_HOLD_MS,
  type DeletedRows,
} from './cascades'
export {
  exportAll,
  importAll,
  clearAllData,
  countImportedData,
  clearImportedData,
  isImportedProduct,
} from './backup'
export { importSales, importExpenses, importStock } from './imports'
export {
  groupProducts,
  attachProductsToDesign,
  dissolveDesign,
  addSizeToDesign,
} from './designs'
