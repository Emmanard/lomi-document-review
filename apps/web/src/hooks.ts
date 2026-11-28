import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "./api";
import { POLL_INTERVAL_MS } from "./lib/poll";

export interface Resource<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/**
 * Fetches a resource and, only while `shouldPoll(data)` is true, refetches every 2 seconds.
 * `key` identifies what is being shown: changing it clears the data and loads again.
 */
export function useResource<T>(load: () => Promise<T>, key: string, shouldPoll: (data: T | null) => boolean): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const loadRef = useRef(load);
  const pollRef = useRef(shouldPoll);
  const keyRef = useRef(key);
  loadRef.current = load;
  pollRef.current = shouldPoll;

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    if (keyRef.current !== key) {
      keyRef.current = key;
      setData(null);
      setLoading(true);
    }

    const run = async (): Promise<void> => {
      try {
        const next = await loadRef.current();
        if (cancelled) return;
        setData(next);
        setError(null);
        setLoading(false);
        if (pollRef.current(next)) timer = window.setTimeout(() => void run(), POLL_INTERVAL_MS);
      } catch (e) {
        if (cancelled) return;
        setError(errorText(e));
        setLoading(false);
        // Keep trying quietly after a failed refresh so a brief outage heals itself.
        timer = window.setTimeout(() => void run(), POLL_INTERVAL_MS * 2);
      }
    };
    void run();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [key, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload };
}
