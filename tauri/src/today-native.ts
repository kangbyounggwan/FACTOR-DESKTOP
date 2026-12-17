import { Channel, invoke } from "@tauri-apps/api/core";
import type { ScheduleSnapshot, TodayServices } from "./today";

import type { TaskRequest, TaskResult } from "./task-sync-core";

export function syncToday(generation: number, input: TaskRequest) {
  return invoke<TaskResult>("today_sync", { generation, input });
}

export const todayNative: TodayServices = {
  store(generation, update) {
    return invoke<ScheduleSnapshot>("today_store", {
      generation,
      update: update ?? null,
    });
  },
  attention() {
    // A denied or unavailable taskbar signal must not interrupt the in-app alert.
    void invoke("today_attention").catch(() => {});
  },
  watchClock(tick) {
    const sink = new Channel<number>();
    sink.onmessage = tick;
    void invoke("today_clock", { sink }).catch(() => {});
    return () => {
      sink.onmessage = () => {};
    };
  },
  wakeAfter(ms, tick) {
    const timeout = window.setTimeout(tick, ms);
    return () => window.clearTimeout(timeout);
  },
};
