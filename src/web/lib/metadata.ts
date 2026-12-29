import { useEffect, useRef, useState } from 'react';
import { get } from './api';

export interface Metadata {
  tags: { id: number; name: string; color?: string | null; document_count?: number }[];
  correspondents: { id: number; name: string; document_count?: number }[];
  documentTypes: { id: number; name: string; document_count?: number }[];
  customFields: CustomFieldMeta[];
  /** Names of the storage paths (empty where the API user cannot read them). */
  storagePaths?: { id: number; name: string }[];
}

export interface CustomFieldMeta {
  id: number;
  name: string;
  data_type: string;
  document_count?: number;
  /** Currency of monetary fields, options of select fields (old Paperless-ngx: plain strings, the value is the index). */
  extra_data?: { default_currency?: string | null; select_options?: ({ id: string; label: string } | string)[] } | null;
}

let cache: { at: number; promise: Promise<Metadata> } | null = null;

export function loadMetadata(force = false): Promise<Metadata> {
  if (!cache || force || Date.now() - cache.at > 60_000) {
    const promise = get<Metadata>('/api/metadata');
    cache = { at: Date.now(), promise };
    promise.catch(() => {
      cache = null;
    });
  }
  return cache.promise;
}

export interface MetadataLookup extends Metadata {
  tagName: (id: number) => string;
  /** The colour stored for a tag, if any (see tagColor.ts for the one shown). */
  tagColor: (id: number) => string | null;
  correspondentName: (id: number | null | undefined) => string | null;
  documentTypeName: (id: number | null | undefined) => string | null;
  storagePathName: (id: number | null | undefined) => string | null;
}

const empty: Metadata = { tags: [], correspondents: [], documentTypes: [], customFields: [] };

export function useMetadata(): MetadataLookup & { loaded: boolean; reload: () => void } {
  const [data, setData] = useState<Metadata | null>(null);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    loadMetadata(nonce > 0)
      .then((m) => alive && setData(m))
      .catch(() => alive && setData(empty));
    return () => {
      alive = false;
    };
  }, [nonce]);
  const m = data ?? empty;
  const tags = new Map(m.tags.map((t) => [t.id, t.name]));
  const tagColors = new Map(m.tags.map((t) => [t.id, t.color ?? null]));
  const corr = new Map(m.correspondents.map((t) => [t.id, t.name]));
  const types = new Map(m.documentTypes.map((t) => [t.id, t.name]));
  const paths = new Map((m.storagePaths ?? []).map((p) => [p.id, p.name]));

  // An id that is not in the (cached) lists was created since they were loaded – typically a
  // correspondent or tag the AI just added. Load the lists again, once per unknown id.
  const unknown = useRef(new Set<string>());
  const retried = useRef(new Set<string>());
  unknown.current.clear();
  const lookup = (map: Map<number, string>, kind: string, id: number): string | undefined => {
    const name = map.get(id);
    if (name === undefined && data) unknown.current.add(`${kind}:${id}`);
    return name;
  };
  // After every render (the lookups happen while rendering); `retried` bounds it to one load per id.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const fresh = [...unknown.current].filter((k) => !retried.current.has(k));
    if (!fresh.length) return;
    for (const k of fresh) retried.current.add(k);
    setNonce((n) => n + 1);
  });

  return {
    ...m,
    loaded: data !== null,
    reload: () => setNonce((n) => n + 1),
    tagName: (id) => lookup(tags, 't', id) ?? `#${id}`,
    tagColor: (id) => tagColors.get(id) ?? null,
    correspondentName: (id) => (id == null ? null : (lookup(corr, 'c', id) ?? null)),
    documentTypeName: (id) => (id == null ? null : (lookup(types, 'd', id) ?? null)),
    // Not reloaded for an unknown id: a storage path is no label the AI creates on the fly.
    storagePathName: (id) => (id == null ? null : (paths.get(id) ?? null)),
  };
}
