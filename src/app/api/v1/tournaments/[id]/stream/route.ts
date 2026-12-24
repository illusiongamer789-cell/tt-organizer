import { NextRequest } from "next/server";
import { subscribeCourtboard } from "@/lib/realtime";
import { listMatchesAndTiesAsync } from "@/lib/tournament-store";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const encoder = new TextEncoder();
  const initialSnapshot = await listMatchesAndTiesAsync(id);

  const stream = new ReadableStream({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(
          encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        );
      };

      send("snapshot", initialSnapshot);

      const unsubscribe = subscribeCourtboard(id, (ev) => {
        send(ev.type, ev);
      });

      const hb = setInterval(() => {
        send("heartbeat", { ts: new Date().toISOString() });
      }, 15_000);

      request.signal.addEventListener("abort", () => {
        clearInterval(hb);
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
