import type { Message } from "@hivehack-io/sdk/v2/client"

// Messages must be ordered chronologically, NOT by ID string. Message IDs were
// generated with a descending scheme in older builds (`msg_ff...`) and an
// ascending scheme in current builds (`msg_00...`). String comparison puts all
// ascending IDs before all descending IDs, which inverts the timeline for
// sessions that span the scheme switch: new messages sort to the top of the
// list and appear to "never arrive" after sending.
export const messageCmp = (a: Message, b: Message) =>
  (a.time?.created ?? 0) - (b.time?.created ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

// Insertion index into a chronologically sorted message list.
export function messageIndex(messages: Message[], message: Message) {
  let low = 0
  let high = messages.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (messageCmp(messages[mid], message) < 0) low = mid + 1
    else high = mid
  }
  return low
}

// Locate a message by id in a chronologically sorted list (linear scan —
// the list is not sorted by id so binary search by id is invalid).
export function messageFind(messages: Message[], id: string) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.id === id) return i
  }
  return -1
}
