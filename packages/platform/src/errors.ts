/** Throw from a consumer or job when a later attempt may succeed (missing prerequisite, a dependency down). */
export class RetryableError extends Error {
  override name = "RetryableError";
}

/** Throw from a consumer or job when the input can never succeed. The message goes straight to the dead-letter queue. */
export class PermanentError extends Error {
  override name = "PermanentError";
}
