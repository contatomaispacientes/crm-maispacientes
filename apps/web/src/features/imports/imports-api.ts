import type {
  ImportCommitResponse,
  ImportListResponse,
  ImportMode,
  ImportPreviewResponse,
  ImportRowData,
  ImportUndoResponse,
} from '@crmsociais/shared';
import { get, post } from '@/lib/api';

const enc = encodeURIComponent;
const imports = (locationId: string) => `/locations/${enc(locationId)}/imports`;

/** Chamadas da importação CSV (spec 06, seção 3.5). */
export const importsApi = {
  preview: (locationId: string, rows: ImportRowData[]) =>
    post<ImportPreviewResponse>(`${imports(locationId)}/preview`, { rows }),
  commit: (locationId: string, input: { fileName: string; mode: ImportMode; rows: ImportRowData[] }) =>
    post<ImportCommitResponse>(imports(locationId), input),
  list: (locationId: string, signal?: AbortSignal) =>
    get<ImportListResponse>(imports(locationId), undefined, signal),
  undo: (locationId: string, importId: string) =>
    post<ImportUndoResponse>(`${imports(locationId)}/${enc(importId)}/undo`),
};

export const importsKeys = {
  list: (locationId: string) => ['imports', locationId] as const,
};
