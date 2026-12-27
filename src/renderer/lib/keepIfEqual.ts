/**
 * Returns `prev` when `next` carries the same data, so state that a refresh
 * read again but that did not change keeps its identity and re-renders nothing.
 * For plain JSON data, which is all that crosses IPC here.
 */
export function keepIfEqual<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}
