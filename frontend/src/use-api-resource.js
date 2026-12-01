import { useEffect, useState } from 'react';
import { api } from './api.js';

// Identity is part of the key so account changes cannot display old private data.
export function useApiResource(path, identity) {
  const [revision, setRevision] = useState(0);
  const key = JSON.stringify([path, identity, revision]);
  const [state, setState] = useState({});
  useEffect(() => {
    if (!identity) return;
    const controller = new AbortController();
    api(path, { signal: controller.signal }).then(
      (data) => {
        if (!controller.signal.aborted) setState({ key, data });
      },
      (error) => {
        if (!controller.signal.aborted) setState({ key, error });
      },
    );
    return () => controller.abort();
  }, [path, identity, key]);
  return {
    ...(state.key === key ? state : {}),
    loading: Boolean(identity) && state.key !== key,
    reload: () => setRevision((n) => n + 1),
  };
}
