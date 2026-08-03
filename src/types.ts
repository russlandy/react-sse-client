/**
 * A dispatched Server-Sent Event delivered to consumers.
 *
 * @typeParam T - The type of {@link SSEEvent.data} after optional validation.
 *   Without a validator this is the raw `string` payload.
 */
export interface SSEEvent<T = string> {
  /** The event type (`event:` field), or `"message"` when none was sent. */
  readonly event: string;
  /** The payload — validated/parsed when a validator is configured, else the raw string. */
  readonly data: T;
  /** The original, unparsed `data:` payload. */
  readonly raw: string;
  /** The last event ID in effect for this event. */
  readonly lastEventId: string;
}

/** Lifecycle status of an {@link SSEClient}. */
export type SSEStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

/** Tuning for the exponential-backoff reconnect schedule. */
export interface BackoffOptions {
  /** Delay before the first reconnect attempt, in ms. Default `1000`. */
  initialMs?: number;
  /** Upper bound on the delay, in ms. Default `30000`. */
  maxMs?: number;
  /** Multiplier applied per consecutive failure. Default `2`. */
  factor?: number;
  /** Apply full jitter to spread out reconnect storms. Default `true`. */
  jitter?: boolean;
}

/** Controls how the `Last-Event-ID` is replayed to the server on reconnect. */
export interface LastEventIdOptions {
  /** Send the standard `Last-Event-ID` request header. Default `true`. */
  header?: boolean;
  /** Also send the id as this query-string parameter. Default: disabled. */
  param?: string;
}

/** A function that turns a raw `data:` string into a typed payload; may throw. */
export type ParseFn<T> = (raw: string) => T;

/**
 * A minimal, dependency-free view of the
 * [Standard Schema](https://standardschema.dev) interface. Any Standard
 * Schema-compatible validator (Zod 3.24+, Valibot, ArkType, …) satisfies this
 * shape without the library taking a direct dependency on it.
 */
export interface StandardSchemaV1<Output = unknown> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
  };
}

export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey> | undefined;
}

export type StandardSchemaResult<T> =
  | { readonly value: T; readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<StandardSchemaIssue>; readonly value?: undefined };

/** A payload validator: either a plain parse function or a Standard Schema. */
export type Validator<T> = ParseFn<T> | StandardSchemaV1<T>;

/** Options for {@link SSEClient}. */
export interface SSEClientOptions<T = unknown> {
  /** Extra request headers, e.g. `{ Authorization: 'Bearer …' }`. */
  headers?: HeadersInit;
  /** Send credentials cross-origin (maps to `fetch` `credentials: 'include'`). */
  withCredentials?: boolean;
  /** HTTP method. Default `GET`. Use `POST` for request-body SSE endpoints. */
  method?: string;
  /** Request body, for non-GET methods. */
  body?: BodyInit;
  /** Exponential-backoff tuning. */
  backoff?: BackoffOptions;
  /**
   * Force a reconnect if no bytes arrive for this many ms — defends against
   * half-open TCP connections where `read()` hangs forever. Default `45000`.
   * Set to `0` to disable.
   */
  idleTimeoutMs?: number;
  /** `Last-Event-ID` replay configuration. */
  lastEventId?: LastEventIdOptions;
  /**
   * Validate/transform each event's `data`. A plain function receives the raw
   * string; a Standard Schema receives `JSON.parse(raw)`. Validation must be
   * synchronous. On failure the event is dropped and {@link onError} fires.
   */
  parse?: Validator<T>;
  /**
   * A connection is considered "stable" — and the backoff counter reset — only
   * after it has been open at least this long *and* delivered ≥1 event. This
   * stops a flapping uplink from pinning the delay at its minimum. Default `5000`.
   */
  stableConnectionMs?: number;
  /** Connect immediately on construction. Default `true`. */
  autoConnect?: boolean;
  /** Called with the `Response` each time a connection opens. */
  onOpen?: (response: Response) => void;
  /** Called on every transport error (transient or fatal). */
  onError?: (error: SSEError) => void;
  /** Called whenever {@link SSEClient.status} changes. */
  onStatusChange?: (status: SSEStatus) => void;
  /** Injectable `fetch`, primarily for testing. Defaults to the global. */
  fetch?: typeof fetch;
  /** Injectable clock, primarily for testing. Defaults to `Date.now`. */
  now?: () => number;
}

export interface SSEErrorInit {
  cause?: unknown;
  response?: Response;
  /** `true` when the error terminated the client without a reconnect. */
  fatal?: boolean;
}

/** Error surfaced by the transport for both transient and fatal failures. */
export class SSEError extends Error {
  /** The HTTP response, when the failure came from one. */
  readonly response: Response | undefined;
  /** Whether this error stopped the client for good (no reconnect). */
  readonly fatal: boolean;

  constructor(message: string, init: SSEErrorInit = {}) {
    super(message, init.cause !== undefined ? { cause: init.cause } : undefined);
    this.name = 'SSEError';
    this.response = init.response;
    this.fatal = init.fatal ?? false;
  }
}
