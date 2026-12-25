import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export type QueryKey = readonly unknown[];

type QueryStatus = "pending" | "success" | "error";

type QueryEntry<T = unknown> = {
  data: T | undefined;
  error: unknown;
  status: QueryStatus;
  updatedAt: number;
  invalidated: boolean;
};

const EMPTY_ENTRY: QueryEntry<never> = {
  data: undefined,
  error: undefined,
  status: "pending",
  updatedAt: 0,
  invalidated: false,
};

export type InfiniteData<TPage> = {
  pages: TPage[];
  pageParams: unknown[];
};

type QueryClientConfig = {
  defaultOptions?: {
    queries?: {
      staleTime?: number;
      refetchOnWindowFocus?: boolean;
      retry?: number;
    };
  };
};

const hashKey = (queryKey: QueryKey): string => JSON.stringify(queryKey);

const keyMatchesPrefix = (targetHash: string, prefix: QueryKey): boolean => {
  try {
    const parsed = JSON.parse(targetHash) as unknown;
    if (!Array.isArray(parsed) || parsed.length < prefix.length) return false;
    for (let i = 0; i < prefix.length; i++) {
      if (JSON.stringify(parsed[i]) !== JSON.stringify(prefix[i])) return false;
    }
    return true;
  } catch {
    return false;
  }
};

export class QueryClient {
  private entries = new Map<string, QueryEntry>();
  private listeners = new Map<string, Set<() => void>>();
  private inflight = new Map<string, Promise<unknown>>();
  private generation = 0;
  readonly defaultStaleTime: number;
  readonly defaultRetry: number;

  constructor(config?: QueryClientConfig) {
    this.defaultStaleTime = config?.defaultOptions?.queries?.staleTime ?? 0;
    this.defaultRetry = config?.defaultOptions?.queries?.retry ?? 1;
  }

  getEntry<T>(keyHash: string): QueryEntry<T> {
    return (this.entries.get(keyHash) as QueryEntry<T> | undefined) ?? EMPTY_ENTRY;
  }

  getQueryData<T>(queryKey: QueryKey): T | undefined {
    return this.entries.get(hashKey(queryKey))?.data as T | undefined;
  }

  setQueryData<T>(
    queryKey: QueryKey,
    updater: T | ((old: T | undefined) => T | undefined),
  ): T | undefined {
    const keyHash = hashKey(queryKey);
    const prev = this.entries.get(keyHash)?.data as T | undefined;
    const next =
      typeof updater === "function"
        ? (updater as (old: T | undefined) => T | undefined)(prev)
        : updater;
    if (next === undefined) return prev;
    if (Object.is(prev, next) && this.entries.get(keyHash)?.status === "success") {
      return next;
    }
    const previous = this.entries.get(keyHash);
    this.entries.set(keyHash, {
      data: next,
      error: undefined,
      status: "success",
      updatedAt: Date.now(),
      // One live update does not bring back what was missed. Only a fetch does.
      invalidated: previous?.invalidated ?? false,
    });
    this.notify(keyHash);
    return next;
  }

  subscribe(keyHash: string, listener: () => void): () => void {
    let set = this.listeners.get(keyHash);
    if (!set) {
      set = new Set();
      this.listeners.set(keyHash, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(keyHash);
    };
  }

  private notify(keyHash: string) {
    const set = this.listeners.get(keyHash);
    if (!set) return;
    for (const listener of set) listener();
  }

  isFetching(keyHash: string): boolean {
    return this.inflight.has(keyHash);
  }

  async runFetch<T>(
    keyHash: string,
    fn: () => Promise<T> | T,
    retry = this.defaultRetry,
  ): Promise<T> {
    const existing = this.inflight.get(keyHash) as Promise<T> | undefined;
    if (existing) return existing;

    const gen = this.generation;
    const run = (async () => {
      let attempt = 0;
      while (true) {
        try {
          const data = await fn();
          if (gen === this.generation) {
            this.entries.set(keyHash, {
              data,
              error: undefined,
              status: "success",
              updatedAt: Date.now(),
              invalidated: false,
            });
            this.notify(keyHash);
          }
          return data;
        } catch (err) {
          if (attempt < retry && gen === this.generation) {
            attempt++;
            await new Promise((r) => setTimeout(r, 150 * attempt));
            continue;
          }
          if (gen === this.generation) {
            const prev = this.entries.get(keyHash);
            this.entries.set(keyHash, {
              data: prev?.data,
              error: err,
              status: "error",
              updatedAt: prev?.updatedAt ?? 0,
              invalidated: false,
            });
            this.notify(keyHash);
          }
          throw err;
        }
      }
    })().finally(() => {
      if (this.inflight.get(keyHash) === run) {
        this.inflight.delete(keyHash);
      }
    });

    this.inflight.set(keyHash, run);
    return run;
  }

  async invalidateQueries(filters?: { queryKey?: QueryKey }): Promise<void> {
    const prefix = filters?.queryKey;
    const matched: string[] = [];
    for (const [keyHash, entry] of this.entries) {
      if (!prefix || keyMatchesPrefix(keyHash, prefix)) {
        this.entries.set(keyHash, { ...entry, invalidated: true });
        matched.push(keyHash);
      }
    }
    for (const keyHash of matched) {
      this.notify(keyHash);
    }
  }

  clear(): void {
    this.generation++;
    this.inflight.clear();
    const keys = [...this.entries.keys(), ...this.listeners.keys()];
    this.entries.clear();
    for (const keyHash of new Set(keys)) {
      this.notify(keyHash);
    }
  }
}

const QueryClientContext = createContext<QueryClient | null>(null);

export function QueryClientProvider({
  client,
  children,
}: {
  client: QueryClient;
  children?: ReactNode;
}) {
  return (
    <QueryClientContext.Provider value={client}>
      {children}
    </QueryClientContext.Provider>
  );
}

export function useQueryClient(): QueryClient {
  const client = useContext(QueryClientContext);
  if (!client) {
    throw new Error("useQueryClient must be used inside QueryClientProvider");
  }
  return client;
}

export function useQuery<TData>(options: {
  queryKey: QueryKey;
  queryFn: () => Promise<TData> | TData;
  enabled?: boolean;
  staleTime?: number;
}) {
  const client = useQueryClient();
  const keyHash = hashKey(options.queryKey);
  const enabled = options.enabled ?? true;
  const staleTime = options.staleTime ?? client.defaultStaleTime;

  const queryFnRef = useRef(options.queryFn);
  useEffect(() => {
    queryFnRef.current = options.queryFn;
  });

  const entry = useSyncExternalStore(
    useCallback(
      (listener) => client.subscribe(keyHash, listener),
      [client, keyHash],
    ),
    useCallback(() => client.getEntry<TData>(keyHash), [client, keyHash]),
  );

  const refetch = useCallback(
    () => client.runFetch(keyHash, () => queryFnRef.current()).catch(() => undefined),
    [client, keyHash],
  );

  useEffect(() => {
    if (!enabled) return;
    const current = client.getEntry<TData>(keyHash);
    const isStale =
      current.invalidated ||
      current.updatedAt === 0 ||
      Date.now() - current.updatedAt >= staleTime;
    if (isStale && !client.isFetching(keyHash)) {
      void client
        .runFetch(keyHash, () => queryFnRef.current())
        .catch(() => undefined);
    }
  }, [client, enabled, entry.invalidated, entry.updatedAt, keyHash, staleTime]);

  return {
    data: entry.data,
    error: entry.error,
    isLoading: enabled && entry.status === "pending" && entry.data === undefined,
    isError: entry.status === "error",
    refetch,
  };
}

export function useInfiniteQuery<TPage, TPageParam = unknown>(options: {
  queryKey: QueryKey;
  initialPageParam: TPageParam;
  queryFn: (ctx: { pageParam: TPageParam }) => Promise<TPage>;
  getNextPageParam: (lastPage: TPage) => TPageParam | null | undefined;
  /** Joins a fresh first page to what is already loaded. Without it, the fresh page replaces everything. */
  mergeFresh?: (
    current: InfiniteData<TPage>,
    fresh: InfiniteData<TPage>,
  ) => InfiniteData<TPage>;
  enabled?: boolean;
  staleTime?: number;
}) {
  const client = useQueryClient();
  const keyHash = hashKey(options.queryKey);
  const enabled = options.enabled ?? true;
  const staleTime = options.staleTime ?? client.defaultStaleTime;
  const [isFetchingNextPage, setIsFetchingNextPage] = useState(false);

  const optsRef = useRef(options);
  useEffect(() => {
    optsRef.current = options;
  });

  const entry = useSyncExternalStore(
    useCallback(
      (listener) => client.subscribe(keyHash, listener),
      [client, keyHash],
    ),
    useCallback(
      () => client.getEntry<InfiniteData<TPage>>(keyHash),
      [client, keyHash],
    ),
  );

  useEffect(() => {
    if (!enabled) return;
    const current = client.getEntry<InfiniteData<TPage>>(keyHash);
    const isStale =
      current.invalidated ||
      current.updatedAt === 0 ||
      Date.now() - current.updatedAt >= staleTime;
    if (isStale && !client.isFetching(keyHash)) {
      void client
        .runFetch<InfiniteData<TPage>>(keyHash, async () => {
          const page = await optsRef.current.queryFn({
            pageParam: optsRef.current.initialPageParam,
          });
          const fresh: InfiniteData<TPage> = {
            pages: [page],
            pageParams: [optsRef.current.initialPageParam],
          };
          const loaded = client.getEntry<InfiniteData<TPage>>(keyHash).data;
          return loaded && optsRef.current.mergeFresh
            ? optsRef.current.mergeFresh(loaded, fresh)
            : fresh;
        })
        .catch(() => undefined);
    }
  }, [client, enabled, entry.invalidated, entry.updatedAt, keyHash, staleTime]);

  const pages = entry.data?.pages;
  const nextPageParam =
    pages && pages.length > 0
      ? options.getNextPageParam(pages[pages.length - 1])
      : undefined;
  const hasNextPage = nextPageParam !== null && nextPageParam !== undefined;

  const fetchNextPage = useCallback(async () => {
    const current = client.getEntry<InfiniteData<TPage>>(keyHash).data;
    if (!current || current.pages.length === 0) return;
    const param = optsRef.current.getNextPageParam(
      current.pages[current.pages.length - 1],
    );
    if (param === null || param === undefined) return;
    setIsFetchingNextPage(true);
    try {
      const nextPage = await optsRef.current.queryFn({ pageParam: param });
      client.setQueryData<InfiniteData<TPage>>(optsRef.current.queryKey, (old) => {
        if (!old) {
          return { pages: [nextPage], pageParams: [param] };
        }
        return {
          pages: [...old.pages, nextPage],
          pageParams: [...old.pageParams, param],
        };
      });
    } finally {
      setIsFetchingNextPage(false);
    }
  }, [client, keyHash]);

  return {
    data: entry.data,
    error: entry.error,
    isLoading: enabled && entry.status === "pending" && entry.data === undefined,
    isError: entry.status === "error",
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
  };
}

export function useMutation<TData, TVariables>(options: {
  mutationFn: (variables: TVariables) => Promise<TData>;
  onSuccess?: (data: TData, variables: TVariables) => void;
  onError?: (error: unknown, variables: TVariables) => void;
}) {
  const [isPending, setIsPending] = useState(false);
  const [isError, setIsError] = useState(false);
  const [error, setError] = useState<unknown>(undefined);
  const optsRef = useRef(options);
  useEffect(() => {
    optsRef.current = options;
  });

  const mutateAsync = useCallback(async (variables: TVariables) => {
    setIsPending(true);
    setIsError(false);
    setError(undefined);
    try {
      const data = await optsRef.current.mutationFn(variables);
      optsRef.current.onSuccess?.(data, variables);
      return data;
    } catch (err) {
      setIsError(true);
      setError(err);
      optsRef.current.onError?.(err, variables);
      throw err;
    } finally {
      setIsPending(false);
    }
  }, []);

  const mutate = useCallback(
    (variables: TVariables) => {
      void mutateAsync(variables).catch(() => undefined);
    },
    [mutateAsync],
  );

  return { mutate, mutateAsync, isPending, isError, error };
}
