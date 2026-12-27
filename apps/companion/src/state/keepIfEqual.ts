/** `prev` when `next` holds the same JSON data, so a refresh that found nothing new renders nothing. */
export function keepIfEqual<T>(prev: T, next: T): T {
  return JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}
