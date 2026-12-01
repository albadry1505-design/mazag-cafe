'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { User } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import type { StoreRow } from '@/lib/types';

interface PortalContextValue {
  user: User | null;
  stores: StoreRow[];
  activeStore: StoreRow | null;
  activeStoreId: string | null;
  setActiveStoreId: (id: string) => void;
  loading: boolean;
  refreshStores: () => Promise<void>;
}

const PortalContext = createContext<PortalContextValue>({
  user: null,
  stores: [],
  activeStore: null,
  activeStoreId: null,
  setActiveStoreId: () => {},
  loading: true,
  refreshStores: async () => {},
});

export function PortalProvider({ children }: { children: React.ReactNode }) {
  const supabase = useMemo(() => createClient(), []);
  const [user, setUser] = useState<User | null>(null);
  const [stores, setStores] = useState<StoreRow[]>([]);
  const [activeStoreId, setActiveStoreIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadStores = useCallback(async () => {
    const { data: authData } = await supabase.auth.getUser();
    setUser(authData.user ?? null);

    if (!authData.user) {
      setStores([]);
      setActiveStoreIdState(null);
      setLoading(false);
      return;
    }

    const { data: storeRows } = await supabase
      .from('stores')
      .select('*')
      .order('created_at', { ascending: true });

    const list = (storeRows ?? []) as StoreRow[];
    setStores(list);
    setActiveStoreIdState((prev) => {
      if (prev && list.some((s) => s.id === prev)) return prev;
      const saved =
        typeof window !== 'undefined' ? window.localStorage.getItem('mazag_portal_store_id') : null;
      if (saved && list.some((s) => s.id === saved)) return saved;
      return list[0]?.id ?? null;
    });
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    void loadStores();
  }, [loadStores]);

  useEffect(() => {
    if (!activeStoreId) return;
    const channel = supabase
      .channel(`store-meta-${activeStoreId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'stores', filter: `id=eq.${activeStoreId}` },
        (payload) => {
          const updated = payload.new as StoreRow;
          setStores((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [supabase, activeStoreId]);

  const setActiveStoreId = (id: string) => {
    setActiveStoreIdState(id);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('mazag_portal_store_id', id);
    }
  };

  const activeStore = stores.find((s) => s.id === activeStoreId) ?? stores[0] ?? null;

  return (
    <PortalContext.Provider
      value={{
        user,
        stores,
        activeStore,
        activeStoreId: activeStore?.id ?? null,
        setActiveStoreId,
        loading,
        refreshStores: loadStores,
      }}
    >
      {children}
    </PortalContext.Provider>
  );
}

export function usePortal() {
  return useContext(PortalContext);
}
