export interface AppleImportResult {
  written: number;
  added: number;
  rejected: Partial<Record<string, number>>;
  records: number;
  skipped: number;
  broken: number;
  own: number;
  sources: number;
}
