import Dexie, { type EntityTable } from "dexie";

export type OfflineMutationStatus =
  | "PENDING"
  | "SYNCING"
  | "CONFLICT"
  | "FAILED"
  | "SYNCED";

export interface OfflineConflictDiff {
  serverState: Record<string, unknown>;
  clientPayload: Record<string, unknown>;
  message: string;
  capturedAt: string;
}

export interface OfflineMutation {
  id?: number;
  clientMutationId: string;
  endpoint: string;
  method: "POST" | "PATCH";
  entityType: "MATCH_SCORE" | "RUBBER_SCORE" | "LINEUP" | "IMPORT";
  entityId: string;
  expectedVersion?: number;
  payload: Record<string, unknown>;
  status: OfflineMutationStatus;
  retries: number;
  lastError?: string;
  conflictDiff?: OfflineConflictDiff;
  createdAt: string;
  updatedAt: string;
}

export interface OfflineSnapshot {
  key: string;
  data: Record<string, unknown>;
  savedAt: string;
}

export class TTOrganizerOfflineDb extends Dexie {
  mutations!: EntityTable<OfflineMutation, "id">;
  snapshots!: EntityTable<OfflineSnapshot, "key">;

  constructor(name = "tt-organizer-offline-v1") {
    super(name);
    this.version(1).stores({
      mutations: "++id, &clientMutationId, status, entityType, entityId, createdAt",
      snapshots: "&key, savedAt",
    });
  }
}

let singletonDb: TTOrganizerOfflineDb | null = null;

export function getOfflineDb(): TTOrganizerOfflineDb {
  if (!singletonDb) {
    singletonDb = new TTOrganizerOfflineDb();
  }
  return singletonDb;
}
