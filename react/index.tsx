import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  SSEClient,
  type SSEClientOptions,
  type SSEError,
  type SSEEvent,
  type SSEStatus,
} from '../src/index.js';

/** State surfaced by {@link useSSE} and {@link useSSEChannel}. */
export interface SSEState<T> {
  /** Payload of the most recent event of the tracked type. */
  data: T | undefined;
  /** Current connection status. */
  status: SSEStatus;
  /** The most recent transport error, if any. */
  error: SSEError | undefined;
  /** The last event ID seen on the tracked event. */
  lastEventId: string;
}

export interface UseSSEOptions<T> extends Omit<SSEClientOptions<T>, 'autoConnect'> {
  /** Event type to surface as {@link SSEState.data}. Default `"message"`. */
  event?: string;
  /** Invoked for every event of the tracked type (in addition to `data`). */
  onData?: (event: SSEEvent<T>) => void;
  /** Extra dependencies that, when changed, tear down and reconnect. */
  deps?: ReadonlyArray<unknown>;
  /** Whether to connect. Set `false` to defer. Default `true`. */
  enabled?: boolean;
}

export interface UseSSEResult<T> extends SSEState<T> {
  /** Permanently close the connection. */
  close: () => void;
  /** Force an immediate reconnect. */
  reconnect: () => void;
}

const INITIAL_STATE = {
  data: undefined,
  status: 'idle' as SSEStatus,
  error: undefined,
  lastEventId: '',
};

/**
 * Subscribe a component to a Server-Sent Events endpoint.
 *
 * The client is created on mount, cleaned up on unmount, and re-created when
 * `url`, `enabled`, or any entry of `options.deps` changes. Other options are
 * read from a ref, so changing e.g. `headers` between renders does not reconnect
 * on its own — bump `deps` or call {@link UseSSEResult.reconnect} for that.
 */
export function useSSE<T = string>(url: string, options: UseSSEOptions<T> = {}): UseSSEResult<T> {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [state, setState] = useState<SSEState<T>>(INITIAL_STATE);
  const clientRef = useRef<SSEClient<Record<string, T>> | null>(null);

  const enabled = options.enabled ?? true;
  const extraDeps = options.deps ?? [];

  useEffect(() => {
    if (!enabled) {
      setState(INITIAL_STATE);
      return;
    }

    const {
      event,
      onData: _onData,
      deps: _deps,
      enabled: _enabled,
      ...clientOptions
    } = optionsRef.current;
    const eventType = event ?? 'message';
    const client = new SSEClient<Record<string, T>>(url, {
      ...clientOptions,
      autoConnect: false,
    });
    clientRef.current = client;
    setState((prev) => ({ ...prev, error: undefined }));

    const offStatus = client.onStatusChange((status) => setState((prev) => ({ ...prev, status })));
    const offError = client.onError((error) => setState((prev) => ({ ...prev, error })));
    const offData = client.on(eventType, (e) => {
      setState((prev) => ({ ...prev, data: e.data, lastEventId: e.lastEventId }));
      optionsRef.current.onData?.(e);
    });

    client.connect();

    return () => {
      offStatus();
      offError();
      offData();
      client.close();
      clientRef.current = null;
    };
    // optionsRef holds the latest non-structural options; reconnect only on these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, enabled, ...extraDeps]);

  const close = useCallback(() => clientRef.current?.close(), []);
  const reconnect = useCallback(() => clientRef.current?.reconnect(), []);

  return { ...state, close, reconnect };
}

// --- Provider / shared-connection API --------------------------------------

const SSEClientContext = createContext<SSEClient<Record<string, unknown>> | null>(null);

export interface SSEProviderProps {
  url: string;
  options?: Omit<SSEClientOptions, 'autoConnect'>;
  children: ReactNode;
}

/**
 * Provides a single {@link SSEClient} to descendants so many components can
 * share one connection. The `url` is fixed for the provider's lifetime —
 * remount it with a React `key` to point at a different endpoint.
 */
export function SSEProvider({ url, options, children }: SSEProviderProps): ReactNode {
  const clientRef = useRef<SSEClient<Record<string, unknown>> | null>(null);
  if (clientRef.current === null) {
    clientRef.current = new SSEClient(url, { ...options, autoConnect: false });
  }

  useEffect(() => {
    const client = clientRef.current!;
    client.connect();
    return () => client.close();
    // Intentionally mount-once; see the `url` note in the doc comment.
  }, []);

  return createElement(SSEClientContext.Provider, { value: clientRef.current }, children);
}

/** Access the shared {@link SSEClient} from the nearest {@link SSEProvider}. */
export function useSSEClient(): SSEClient<Record<string, unknown>> {
  const client = useContext(SSEClientContext);
  if (!client) {
    throw new Error('useSSEClient must be used within an <SSEProvider>');
  }
  return client;
}

/**
 * Subscribe to a single event type on the shared provider connection. Returns
 * the same reactive {@link SSEState} shape as {@link useSSE}.
 */
export function useSSEChannel<T = string>(eventType = 'message'): SSEState<T> {
  const client = useSSEClient();
  const [state, setState] = useState<SSEState<T>>({
    ...INITIAL_STATE,
    status: client.status,
  });

  useEffect(() => {
    setState((prev) => ({ ...prev, status: client.status }));
    const offStatus = client.onStatusChange((status) => setState((prev) => ({ ...prev, status })));
    const offError = client.onError((error) => setState((prev) => ({ ...prev, error })));
    const offData = client.on(eventType, (e) => {
      setState((prev) => ({ ...prev, data: e.data as T, lastEventId: e.lastEventId }));
    });
    return () => {
      offStatus();
      offError();
      offData();
    };
  }, [client, eventType]);

  return state;
}
