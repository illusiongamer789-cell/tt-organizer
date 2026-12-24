export type RealtimeEventType =
  | "match.updated"
  | "rubber.updated"
  | "table.called"
  | "timer.updated"
  | "settings.updated"
  | "press.published"
  | "heartbeat";

export interface RealtimeEvent {
  type: RealtimeEventType;
  tournamentId: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

type Subscriber = (event: RealtimeEvent) => void;

function getBusMap(): Map<string, Set<Subscriber>> {
  const g = globalThis as typeof globalThis & {
    __ttRealtimeBus?: Map<string, Set<Subscriber>>;
  };
  if (!g.__ttRealtimeBus) g.__ttRealtimeBus = new Map();
  return g.__ttRealtimeBus;
}

export function subscribeCourtboard(
  tournamentId: string,
  cb: Subscriber,
): () => void {
  const bus = getBusMap();
  if (!bus.has(tournamentId)) bus.set(tournamentId, new Set());
  bus.get(tournamentId)!.add(cb);
  return () => {
    const set = bus.get(tournamentId);
    if (!set) return;
    set.delete(cb);
    if (set.size === 0) bus.delete(tournamentId);
  };
}

/**
 * Publishes an event to all connected SSE courtboard/TV subscribers
 * (and optionally broadcasts to Supabase Realtime Broadcast when configured).
 */
export function publishCourtboardEvent(
  tournamentId: string,
  type: RealtimeEventType,
  payload: Record<string, unknown>,
): void {
  const event: RealtimeEvent = {
    type,
    tournamentId,
    timestamp: new Date().toISOString(),
    payload,
  };
  const set = getBusMap().get(tournamentId);
  if (set) {
    for (const cb of set) {
      try {
        cb(event);
      } catch {
        // Ignore broken listener
      }
    }
  }
}
