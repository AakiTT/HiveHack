import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"

export namespace Goal {
  export const Event = {
    /**
     * Published when the agent reports the session goal as achieved (via the
     * goal_complete tool). The web UI listens for this to notify the user.
     */
    Completed: BusEvent.define(
      "session.goal.completed",
      z.object({
        sessionID: z.string(),
        summary: z.string(),
      }),
    ),
  }

  export function complete(sessionID: string, summary: string) {
    Bus.publish(Event.Completed, { sessionID, summary })
  }
}
