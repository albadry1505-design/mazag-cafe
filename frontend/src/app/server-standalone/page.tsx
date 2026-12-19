'use client';

import axios, { AxiosInstance } from 'axios';
import toast from 'react-hot-toast';
import {
  ArrowLeftRight,
  Bell,
  ChefHat,
  Delete,
  KeyRound,
  LayoutGrid,
  LogOut,
  Mail,
  RefreshCw,
  ShoppingCart,
  Smartphone,
  UserRound,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { Drawer, DrawerContent, DrawerTrigger } from '@/components/ui/drawer';
import { Button } from '@/components/ui/button';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parsePhone } from '@/lib/phone';
import { useSyncServerLanguage } from '@/lib/i18n';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { toastApiError } from '@/lib/api-error';
import { parseLoginFailure } from '@/lib/login-errors';
import { formatCurrencyForTenant } from '@/lib/countries';
import { createPaymentIdempotencyKey } from '@/lib/payment-idempotency';
import { generateCartItemId } from '@/lib/cart-identity';
import { productNeedsCustomizer, scannedVariantNeedsCustomizer } from '@/lib/product-variants';
import AddonModal from '@/components/pos/AddonModal';
import ProductGrid from '@/components/pos/ProductGrid';
import { SplitCheckModal } from '@/components/pos/SplitCheckModal';
import MoveTableModal from '@/components/tables/MoveTableModal';
import { AccountCredentialsDialog } from '@/components/auth/AccountCredentialsDialog';
import { ROLE_LABEL_KEYS } from '@/lib/i18n-enums';
import { tenantCan } from '@/lib/permissions';
import { usePosSettingsStore, type ProductTileSize } from '@/store/pos-settings';
import type {
  Addon,
  Bill,
  Category,
  Order,
  Product,
  ProductVariant,
  Table as FullTable,
  Tenant,
} from '@/lib/types';
import { cartItemToOrderItem } from '@/lib/cart-order-item';
import {
  calculateDraftTotal,
  clearDraftsStorage,
  emptyTableDraft,
  getActiveOrderOfTable,
  getDraftLineCount,
  getReadyItemCount,
  loadDraftsFromStorage,
  parseVariantSelectionName,
  saveDraftsToStorage,
  sendAttemptSignature,
  TAKEAWAY_KEY,
  type CustomerSearchResult,
  type DraftLine,
  type HeldOrderSummary,
  type PinUser,
  type SendSnapshot,
  type ServerAppInfo,
  type ServerOrder,
  type ServerOrderItem,
  type ServerTable,
  type ServerUser,
  type TableDraft,
  type TableFilter,
} from '@/components/server-app/types';
import { ServerTablesPanel } from '@/components/server-app/ServerTablesPanel';
import { ServerTicketPanel } from '@/components/server-app/ServerTicketPanel';
import { ServerManagerPinModal } from '@/components/server-app/ServerManagerPinModal';
import { ServerBillPreviewModal } from '@/components/server-app/ServerBillPreviewModal';
import { ServerPaymentModal } from '@/components/server-app/ServerPaymentModal';

const TOKEN_KEY = 'flocafe:server-app-token';
const RUSH_BILL_WITH_KOT_KEY = 'flocafe:server-app-rush-bill-with-kot';
const POLL_INTERVAL_MS = 7000;

function createApi(): AxiosInstance {
  const api = axios.create({ baseURL: window.location.origin, timeout: 10000 });
  api.interceptors.request.use((config) => {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });
  api.interceptors.response.use(
    (response) => response,
    (error) => {
      const sentAuth = error.config?.headers?.Authorization;
      const currentToken = localStorage.getItem(TOKEN_KEY);
      if (error.response?.status === 401 && currentToken && sentAuth === `Bearer ${currentToken}`) {
        localStorage.removeItem(TOKEN_KEY);
      }
      return Promise.reject(error);
    },
  );
  return api;
}

function money(value: number | string, regional: ServerAppInfo | null) {
  return formatCurrencyForTenant(
    Number(value || 0),
    regional?.country || '',
    regional?.currency || '',
  );
}

type ManagerPinAction =
  | { kind: 'void_item'; orderId: number; itemId: number; label: string }
  | { kind: 'cancel_order'; orderId: number; orderNumber: string };

export default function ServerStandalonePage() {
  // Syncs tenant language preference from /api/server-app/info.
  useSyncServerLanguage('/api/server-app/info');
  const t = useTranslations('serverApp');
  const tAuth = useTranslations('auth');
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const tSettings = useTranslations('settings');
  const tStaff = useTranslations('staff');

  const apiErrorT = (key: string): string => key;
  const api = useMemo(() => (typeof window !== 'undefined' ? createApi() : null), []);

  const [loading, setLoading] = useState(true);
  const [loginLoading, setLoginLoading] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [pinRoster, setPinRoster] = useState<
    { status: 'loading' | 'error' } | { status: 'ready'; users: PinUser[] }
  >({ status: 'loading' });
  const [pinRosterAttempt, setPinRosterAttempt] = useState(0);
  const pinUsers = pinRoster.status === 'ready' ? pinRoster.users : [];
  const [selectedPinUser, setSelectedPinUser] = useState<PinUser | null>(null);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const [signInMode, setSignInMode] = useState<'pin' | 'password' | null>(null);
  const [user, setUser] = useState<ServerUser | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [regional, setRegional] = useState<ServerAppInfo | null>(null);

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [tables, setTables] = useState<ServerTable[]>([]);
  const [tablesLoaded, setTablesLoaded] = useState(false);
  const [heldOrders, setHeldOrders] = useState<HeldOrderSummary[]>([]);
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [orderLoadedTableId, setOrderLoadedTableId] = useState<string>('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [draftsByTable, setDraftsByTable] = useState<Record<string, TableDraft>>({});
  const [currentOrder, setCurrentOrder] = useState<ServerOrder | null>(null);

  const [customerResults, setCustomerResults] = useState<CustomerSearchResult[]>([]);
  const [customerSearched, setCustomerSearched] = useState(false);
  const customerDebounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const customerAbortRef = useRef<AbortController | null>(null);

  const [addonModalProduct, setAddonModalProduct] = useState<Product | null>(null);
  const [addonModalQuantity, setAddonModalQuantity] = useState(1);
  const [addonModalVariant, setAddonModalVariant] = useState<ProductVariant | null>(null);
  const [editingDraftLine, setEditingDraftLine] = useState<DraftLine | null>(null);

  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [tablesDrawerOpen, setTablesDrawerOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<'tables' | 'menu'>('menu');
  const [tablesViewMode, setTablesViewMode] = useState<'list' | 'plan'>('list');
  const [tableFilter, setTableFilter] = useState<TableFilter>('all');
  const [tileSize, setTileSize] = useState<ProductTileSize>(() => {
    try {
      return usePosSettingsStore.getState?.()?.productTileSize ?? 'medium';
    } catch {
      return 'medium';
    }
  });
  const [rushPrintBillWithKot, setRushPrintBillWithKot] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return false;
    try {
      return localStorage.getItem(RUSH_BILL_WITH_KOT_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [moveTableModalOpen, setMoveTableModalOpen] = useState(false);
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [billPreviewOpen, setBillPreviewOpen] = useState(false);
  const [managerPinAction, setManagerPinAction] = useState<ManagerPinAction | null>(null);
  const [managerPinError, setManagerPinError] = useState('');
  const [managerPinBusy, setManagerPinBusy] = useState(false);
  const [confirmCancelOrder, setConfirmCancelOrder] = useState<ServerOrder | null>(null);
  const [confirmCancelItem, setConfirmCancelItem] = useState<ServerOrderItem | null>(null);

  const [splitModalState, setSplitModalState] = useState<{ bill: Bill; order: Order } | null>(null);
  const [paymentModalBills, setPaymentModalBills] = useState<Bill[] | null>(null);

  const [sending, setSending] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [offlineWarning, setOfflineWarning] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');

  const sendInFlightRef = useRef(false);
  const sendAttemptsByTableRef = useRef<
    Record<string, { signature: string; nonce: string; snapshot: SendSnapshot }>
  >({});
  const sendSeqRef = useRef(0);
  const addonModalSendSeqRef = useRef(0);
  const editingDraftSendSeqRef = useRef(0);
  const selectedTableIdRef = useRef('');
  const orderLoadedTableIdRef = useRef('');
  const orderLookupFailedRef = useRef(false);
  const orderLoadSeqRef = useRef(0);
  const authSessionSeqRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);
  const knownReadyItemIdsRef = useRef<Set<number> | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const [autoLockMinutes, setAutoLockMinutes] = useState(0);
  const lastActivityRef = useRef(0);
  const liveDraftsRef = useRef<Record<string, TableDraft>>({});
  const suspendedSessionRef = useRef<{
    ownerId: string;
    selectedTableId: string;
    draftsByTable: Record<string, TableDraft>;
    attempts: Record<string, { signature: string; nonce: string; snapshot: SendSnapshot }>;
  } | null>(null);

  const userTenant = user as unknown as Tenant;
  const canMoveTable = tenantCan(userTenant, 'tables.orders.move');
  const canCreateOrders = tenantCan(userTenant, 'orders.create');
  const canUpdateStatus = tenantCan(userTenant, 'orders.status.update');
  const canCancelItems = tenantCan(userTenant, 'orders.item.cancel');
  const canVoidItems = tenantCan(userTenant, 'orders.item.void');
  const canUpdateOrderCustomer = tenantCan(userTenant, 'orders.customer.update');
  const canManageTables = tenantCan(userTenant, 'tables.manage');
  const canManageHeldOrders = tenantCan(userTenant, 'held-orders.manage');
  const canReadBills = tenantCan(userTenant, 'bills.read');
  const canGenerateBills = tenantCan(userTenant, 'bills.generate');
  const canTakePayment = tenantCan(userTenant, 'payments.take');

  const kdsEnabled = regional?.kds_enabled !== false;
  const billPrintingEnabled = Boolean(regional?.bill_printing_enabled);
  const splitChecksEnabled = Boolean(regional?.split_checks_enabled);

  useEffect(() => {
    liveDraftsRef.current = draftsByTable;
    if (user?.id) {
      saveDraftsToStorage(user.id, draftsByTable);
    }
  }, [draftsByTable, user?.id]);

  const currentDraft: TableDraft = useMemo(
    () => (selectedTableId ? draftsByTable[selectedTableId] ?? emptyTableDraft() : emptyTableDraft()),
    [draftsByTable, selectedTableId],
  );

  const heldOrdersByTable = useMemo(() => {
    const map = new Map<string, HeldOrderSummary>();
    for (const h of heldOrders) {
      map.set(h.tableId, h);
    }
    return map;
  }, [heldOrders]);

  const totalReadyCount = useMemo(
    () => tables.reduce((sum, tb) => sum + getReadyItemCount(getActiveOrderOfTable(tb)), 0),
    [tables],
  );

  const updateTableDraft = useCallback(
    (tableId: string, updater: (prev: TableDraft) => TableDraft) => {
      if (!tableId) return;
      setDraftsByTable((prev) => {
        const current = prev[tableId] ?? emptyTableDraft();
        return { ...prev, [tableId]: updater(current) };
      });
    },
    [],
  );

  const cancelPendingCustomerLookup = useCallback(() => {
    clearTimeout(customerDebounceRef.current);
    customerAbortRef.current?.abort();
  }, []);

  const loadUser = useCallback(async () => {
    if (!api || sendInFlightRef.current) return;
    const requestToken = localStorage.getItem(TOKEN_KEY);
    if (!requestToken) return;
    const sessionSeq = authSessionSeqRef.current;
    const res = await api.get('/api/auth/me');
    if (
      sendInFlightRef.current ||
      sessionSeq !== authSessionSeqRef.current ||
      localStorage.getItem(TOKEN_KEY) !== requestToken ||
      !res.data?.user
    ) {
      return;
    }
    const nextUser: ServerUser = res.data.user;
    setUser((prev) => {
      if (!prev || prev.id !== nextUser.id) return prev;
      if (
        prev.role === nextUser.role &&
        prev.name === nextUser.name &&
        prev.email === nextUser.email &&
        prev.has_pin === nextUser.has_pin &&
        (prev.permission_ids || []).join(',') === (nextUser.permission_ids || []).join(',')
      ) {
        return prev;
      }
      return nextUser;
    });
  }, [api]);

  const syncReadyAlerts = useCallback(
    (loadedTables: ServerTable[]) => {
      const nextReadyIds = new Set<number>();
      let newlyReadyTableName: string | null = null;
      let newlyReadyCount = 0;

      for (const tb of loadedTables) {
        const ord = getActiveOrderOfTable(tb);
        if (!ord?.items) continue;
        for (const item of ord.items) {
          if (item.status === 'ready' && !item.superseded) {
            nextReadyIds.add(item.id);
            if (knownReadyItemIdsRef.current && !knownReadyItemIdsRef.current.has(item.id)) {
              newlyReadyCount += 1;
              if (!newlyReadyTableName) newlyReadyTableName = tb.name || tb.number || tb.id;
            }
          }
        }
      }

      if (knownReadyItemIdsRef.current && newlyReadyCount > 0 && newlyReadyTableName) {
        toast.success(
          t('orderReadyToast', { table: newlyReadyTableName, count: newlyReadyCount }),
          { icon: '🔔', duration: 5000 },
        );
      }
      knownReadyItemIdsRef.current = nextReadyIds;
    },
    [t],
  );

  const loadTablesAndHeld = useCallback(
    async (options?: { allowWhileSending?: boolean; signal?: AbortSignal }) => {
      if (!api) return;
      if (sendInFlightRef.current && !options?.allowWhileSending) return;
      const session = authSessionSeqRef.current;
      const token = localStorage.getItem(TOKEN_KEY);
      const tablesPromise = api.get('/api/tables', {
        params: { active: 'true', include_items: '1' },
        signal: options?.signal,
      });
      const heldPromise = canManageHeldOrders
        ? api
            .get('/api/held-orders', { signal: options?.signal })
            .catch(() => ({ data: { orders: [] } }))
        : Promise.resolve({ data: { orders: [] } });

      const [tablesRes, heldRes] = await Promise.all([tablesPromise, heldPromise]);
      if (
        options?.signal?.aborted ||
        session !== authSessionSeqRef.current ||
        token !== localStorage.getItem(TOKEN_KEY)
      ) {
        return;
      }
      if (sendInFlightRef.current && !options?.allowWhileSending) return;

      const loadedTables: ServerTable[] = tablesRes.data.tables || [];
      setTables(loadedTables);
      setTablesLoaded(true);
      setHeldOrders(Array.isArray(heldRes.data?.orders) ? heldRes.data.orders : []);
      setOfflineWarning(false);
      setLastSyncedAt(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      );
      syncReadyAlerts(loadedTables);

      const currentSelected = selectedTableIdRef.current;
      if (!currentSelected && loadedTables[0]) {
        selectedTableIdRef.current = loadedTables[0].id;
        setSelectedTableId(loadedTables[0].id);
      } else if (
        currentSelected &&
        currentSelected !== TAKEAWAY_KEY &&
        orderLoadedTableIdRef.current === currentSelected
      ) {
        const matched = loadedTables.find((tb) => tb.id === currentSelected);
        if (matched) {
          const freshOrder = getActiveOrderOfTable(matched);
          setCurrentOrder((prev) => {
            if (!freshOrder && !prev) return prev;
            if (!freshOrder) return null;
            if (
              prev &&
              prev.id === freshOrder.id &&
              prev.updated_at === freshOrder.updated_at &&
              (prev.items?.length ?? 0) === (freshOrder.items?.length ?? 0)
            ) {
              return prev;
            }
            return freshOrder;
          });
        }
      }
    },
    [api, canManageHeldOrders, syncReadyAlerts],
  );

  const loadCatalogAndTables = useCallback(
    async (options?: { allowWhileSending?: boolean }) => {
      if (!api) return;
      if (sendInFlightRef.current && !options?.allowWhileSending) return;
      const session = authSessionSeqRef.current;
      const token = localStorage.getItem(TOKEN_KEY);
      const [categoriesRes, productsRes] = await Promise.all([
        api.get('/api/categories', { params: { active: 'true' } }),
        api.get('/api/products', { params: { active: 'true' } }),
      ]);
      if (session !== authSessionSeqRef.current || token !== localStorage.getItem(TOKEN_KEY)) return;
      if (sendInFlightRef.current && !options?.allowWhileSending) return;
      setCategories(categoriesRes.data.categories || []);
      setProducts(productsRes.data.products || []);
      await loadTablesAndHeld(options);
    },
    [api, loadTablesAndHeld],
  );

  const loadOrder = useCallback(
    async (tableId: string, options?: { allowWhileSending?: boolean }) => {
      if (!api || !tableId) return;
      if (tableId === TAKEAWAY_KEY) {
        orderLoadedTableIdRef.current = TAKEAWAY_KEY;
        setOrderLoadedTableId(TAKEAWAY_KEY);
        setCurrentOrder(null);
        return;
      }
      if (sendInFlightRef.current && !options?.allowWhileSending) return;
      const loadSeq = ++orderLoadSeqRef.current;
      orderLookupFailedRef.current = false;
      if (!options?.allowWhileSending) {
        orderLoadedTableIdRef.current = '';
        setOrderLoadedTableId('');
      }
      cancelPendingCustomerLookup();
      try {
        const res = await api.get('/api/orders', {
          params: {
            table_id: tableId,
            type: 'dine_in',
            status: 'pending,preparing,ready,served',
            per_page: 1,
          },
        });
        if (
          (sendInFlightRef.current && !options?.allowWhileSending) ||
          loadSeq !== orderLoadSeqRef.current ||
          selectedTableIdRef.current !== tableId
        ) {
          return;
        }
        const order: ServerOrder | null = res.data.orders?.[0] || null;
        setCurrentOrder(order);
        if (order?.customer) {
          updateTableDraft(tableId, (prev) => {
            if (prev.customerPhone || prev.customerName || prev.customerMatch) return prev;
            return {
              ...prev,
              customerName: order.customer?.name || '',
              customerPhone: order.customer?.phone || '',
              customerMatch: order.customer
                ? { id: String(order.customer.id), name: order.customer.name || '' }
                : null,
            };
          });
        }
        setCustomerResults([]);
        setCustomerSearched(false);
        orderLoadedTableIdRef.current = tableId;
        setOrderLoadedTableId(tableId);
      } catch (error) {
        if (
          !options?.allowWhileSending &&
          !sendInFlightRef.current &&
          loadSeq === orderLoadSeqRef.current &&
          selectedTableIdRef.current === tableId
        ) {
          setCurrentOrder(null);
          orderLoadedTableIdRef.current = '';
          setOrderLoadedTableId('');
          orderLookupFailedRef.current = true;
        }
        throw error;
      }
    },
    [api, cancelPendingCustomerLookup, updateTableDraft],
  );

  // Initial bootstrap: server info + session restore.
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    api
      .get<ServerAppInfo>('/api/server-app/info')
      .then((infoResponse) => {
        if (!cancelled) setRegional(infoResponse.data);
        return api.get('/api/auth/me');
      })
      .then((res) => {
        if (!cancelled && res.data?.user) {
          const loadedUser: ServerUser = res.data.user;
          activeUserIdRef.current = loadedUser.id;
          const restored = loadDraftsFromStorage(loadedUser.id);
          if (Object.keys(restored).length > 0) {
            setDraftsByTable(restored);
          }
          setUser(loadedUser);
        }
      })
      .catch((error) => {
        if (error.response?.status === 404) setDisabled(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const userId = user?.id;

  useEffect(() => {
    activeUserIdRef.current = userId ?? null;
  }, [userId]);

  useEffect(() => {
    if (!api || user || disabled || loading) return;
    let cancelled = false;
    api
      .get('/api/auth/pin-users')
      .then((res) => {
        if (cancelled) return;
        setPinRoster(
          Array.isArray(res.data?.users)
            ? { status: 'ready', users: res.data.users }
            : { status: 'error' },
        );
      })
      .catch(() => {
        if (!cancelled) setPinRoster({ status: 'error' });
      });
    return () => {
      cancelled = true;
    };
  }, [api, user, disabled, loading, pinRosterAttempt]);

  useEffect(() => {
    if (!api || !userId) return;
    let cancelled = false;
    const session = authSessionSeqRef.current;
    const token = localStorage.getItem(TOKEN_KEY);
    const refresh = () => {
      api
        .get('/api/settings/auto_lock_minutes')
        .then((response) => {
          if (
            cancelled ||
            session !== authSessionSeqRef.current ||
            token !== localStorage.getItem(TOKEN_KEY)
          ) {
            return;
          }
          const minutes = Number(response.data?.setting?.value);
          if ([0, 1, 5, 15, 30].includes(minutes)) setAutoLockMinutes(minutes);
        })
        .catch(() => {});
    };
    lastActivityRef.current = Date.now();
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
    };
  }, [api, userId]);

  const lockOrSwitchUser = useCallback(() => {
    const currentId = activeUserIdRef.current;
    const token = localStorage.getItem(TOKEN_KEY);
    if (currentId) {
      suspendedSessionRef.current = {
        ownerId: currentId,
        selectedTableId: selectedTableIdRef.current,
        draftsByTable: liveDraftsRef.current,
        attempts: sendAttemptsByTableRef.current,
      };
    }
    authSessionSeqRef.current += 1;
    orderLoadSeqRef.current += 1;
    sendSeqRef.current += 1;
    pollAbortRef.current?.abort();
    cancelPendingCustomerLookup();
    localStorage.removeItem(TOKEN_KEY);
    sendAttemptsByTableRef.current = {};
    selectedTableIdRef.current = '';
    orderLoadedTableIdRef.current = '';
    activeUserIdRef.current = null;
    knownReadyItemIdsRef.current = null;
    setUser(null);
    setEmail('');
    setPassword('');
    setDraftsByTable({});
    setCustomerResults([]);
    setCustomerSearched(false);
    setSelectedTableId('');
    setOrderLoadedTableId('');
    setCurrentOrder(null);
    setAddonModalProduct(null);
    setEditingDraftLine(null);
    setMoveTableModalOpen(false);
    setBillPreviewOpen(false);
    setManagerPinAction(null);
    setSplitModalState(null);
    setPaymentModalBills(null);
    setMobileCartOpen(false);
    setTablesDrawerOpen(false);
    setAutoLockMinutes(0);
    setPinRoster({ status: 'loading' });
    setPinRosterAttempt((n) => n + 1);
    if (token && api) {
      void api
        .post('/api/auth/logout', {}, { headers: { Authorization: `Bearer ${token}` } })
        .catch(() => {});
    }
  }, [api, cancelPendingCustomerLookup]);

  useEffect(() => {
    if (!api || !userId || autoLockMinutes <= 0) return;
    const timeout = autoLockMinutes * 60_000;
    let timer: ReturnType<typeof setTimeout>;
    let locked = false;
    const lock = () => {
      if (locked) return;
      locked = true;
      lockOrSwitchUser();
    };
    const check = () => {
      const remaining = timeout - (Date.now() - lastActivityRef.current);
      if (remaining <= 0) lock();
      else timer = setTimeout(check, remaining);
    };
    const activity = () => {
      lastActivityRef.current = Date.now();
      clearTimeout(timer);
      timer = setTimeout(check, timeout);
    };
    const visible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        check();
      }
    };
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove'] as const;
    events.forEach((event) => window.addEventListener(event, activity, { passive: true }));
    document.addEventListener('visibilitychange', visible);
    check();
    return () => {
      clearTimeout(timer);
      events.forEach((event) => window.removeEventListener(event, activity));
      document.removeEventListener('visibilitychange', visible);
    };
  }, [api, userId, autoLockMinutes, lockOrSwitchUser]);

  // Load catalog + tables once per login session (NOT on every table switch!).
  useEffect(() => {
    if (!userId || !api) return;
    loadCatalogAndTables().catch(() => toast.error(t('couldNotLoadData')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, userId]);

  // Smart background polling for table & kitchen readiness updates.
  useEffect(() => {
    if (!userId || !api) return;
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (sendInFlightRef.current) return;
      pollAbortRef.current?.abort();
      const controller = new AbortController();
      pollAbortRef.current = controller;
      loadTablesAndHeld({ signal: controller.signal }).catch(() => {
        if (!controller.signal.aborted) setOfflineWarning(true);
      });
    }, POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      pollAbortRef.current?.abort();
    };
  }, [api, loadTablesAndHeld, userId]);

  // Load active order when selected table changes.
  useEffect(() => {
    if (!selectedTableId || !userId || !api) return;
    loadOrder(selectedTableId).catch(() => {});
  }, [api, loadOrder, selectedTableId, userId]);

  useEffect(() => {
    if (!userId || !api) return;
    const onFocus = () => {
      loadUser().catch(() => {});
      if (!sendInFlightRef.current) {
        loadTablesAndHeld().catch(() => {});
      }
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, [api, loadTablesAndHeld, loadUser, userId]);

  useEffect(() => {
    return () => {
      clearTimeout(customerDebounceRef.current);
      customerAbortRef.current?.abort();
    };
  }, []);

  function runCustomerSearch(rawQuery: string) {
    if (sendInFlightRef.current) return;
    clearTimeout(customerDebounceRef.current);
    customerAbortRef.current?.abort();
    const trimmed = rawQuery.trim();
    if (trimmed.length < 2) {
      setCustomerResults([]);
      setCustomerSearched(false);
      return;
    }
    customerDebounceRef.current = setTimeout(async () => {
      if (!api || sendInFlightRef.current) return;
      const controller = new AbortController();
      customerAbortRef.current = controller;
      try {
        const { data } = await api.get('/api/customers-search', {
          params: { q: trimmed },
          signal: controller.signal,
        });
        if (controller.signal.aborted || sendInFlightRef.current) return;
        const results: CustomerSearchResult[] = Array.isArray(data)
          ? data
          : Array.isArray(data?.customers)
            ? data.customers
            : [];
        setCustomerResults(results);
        setCustomerSearched(true);
      } catch {
        if (controller.signal.aborted || sendInFlightRef.current) return;
        setCustomerResults([]);
        setCustomerSearched(true);
      }
    }, 280);
  }

  function handleCustomerPhoneChange(value: string) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      customerPhone: value,
      customerMatch: null,
    }));
    runCustomerSearch(value);
  }

  function handleCustomerNameChange(value: string) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      customerName: value,
      customerMatch: null,
    }));
    runCustomerSearch(value);
  }

  async function handleSelectCustomer(customer: CustomerSearchResult) {
    if (!selectedTableId) return;
    setCustomerResults([]);
    setCustomerSearched(false);
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      customerName: customer.name || '',
      customerPhone: customer.phone || '',
      customerMatch: { id: String(customer.id), name: customer.name || '' },
    }));
    if (currentOrder && canUpdateOrderCustomer && api) {
      setBusyActionId('link-customer');
      try {
        const { data } = await api.patch(`/api/orders/${currentOrder.id}/customer`, {
          customer_id: customer.id,
        });
        if (data?.order) setCurrentOrder(data.order);
        toast.success(t('customerLinked'));
      } catch (error) {
        toastApiError(error, t('actionFailed'), apiErrorT);
      } finally {
        setBusyActionId(null);
      }
    }
  }

  async function handleClearCustomer() {
    if (!selectedTableId) return;
    setCustomerResults([]);
    setCustomerSearched(false);
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      customerName: '',
      customerPhone: '',
      customerMatch: null,
    }));
    if (currentOrder && canUpdateOrderCustomer && api) {
      setBusyActionId('link-customer');
      try {
        const { data } = await api.patch(`/api/orders/${currentOrder.id}/customer`, {
          customer_id: null,
        });
        if (data?.order) setCurrentOrder(data.order);
        toast.success(t('customerUnlinked'));
      } catch (error) {
        toastApiError(error, t('actionFailed'), apiErrorT);
      } finally {
        setBusyActionId(null);
      }
    }
  }

  function handleOrderNotesChange(value: string) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      orderNotes: value.slice(0, 200),
    }));
  }

  function handleAppendQuickNote(note: string) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => {
      const existing = prev.orderNotes.trim();
      const next = existing ? `${existing} · ${note}` : note;
      return { ...prev, orderNotes: next.slice(0, 200) };
    });
  }

  function selectTable(tableId: string) {
    if (sendInFlightRef.current) return;
    setTablesDrawerOpen(false);
    setMobileTab('menu');
    if (tableId === selectedTableIdRef.current) {
      if (orderLookupFailedRef.current && tableId !== TAKEAWAY_KEY) {
        loadOrder(tableId).catch(() => toast.error(t('couldNotLoadData')));
      }
      return;
    }
    selectedTableIdRef.current = tableId;
    setMoveTableModalOpen(false);
    setBillPreviewOpen(false);
    orderLookupFailedRef.current = false;
    orderLoadedTableIdRef.current = tableId === TAKEAWAY_KEY ? TAKEAWAY_KEY : '';
    setOrderLoadedTableId(tableId === TAKEAWAY_KEY ? TAKEAWAY_KEY : '');
    orderLoadSeqRef.current += 1;
    cancelPendingCustomerLookup();
    setCustomerResults([]);
    setCustomerSearched(false);
    setCurrentOrder(null);
    setSelectedTableId(tableId);
  }

  function handleRefresh() {
    if (sendInFlightRef.current) return;
    const tableId = selectedTableIdRef.current;
    Promise.all([
      loadUser(),
      loadCatalogAndTables(),
      tableId && tableId !== TAKEAWAY_KEY ? loadOrder(tableId) : Promise.resolve(),
    ])
      .then(() => toast.success(t('refreshed')))
      .catch(() => toast.error(t('refreshFailed')));
  }

  function handleToggleRushPrintBillWithKot() {
    setRushPrintBillWithKot((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(RUSH_BILL_WITH_KOT_KEY, next ? 'true' : 'false');
      } catch {
        // Ignore storage errors on restricted browsers.
      }
      toast(next ? t('rushBillPrintOnToast') : t('rushBillPrintOffToast'), {
        icon: next ? '⚡' : '🧾',
        duration: 3000,
      });
      return next;
    });
  }

  function handleCycleTileSize() {
    const order: ProductTileSize[] = ['small', 'medium', 'large'];
    const next = order[(order.indexOf(tileSize) + 1) % order.length];
    setTileSize(next);
    try {
      usePosSettingsStore.getState?.()?.setProductTileSize?.(next);
    } catch {
      // Ignore if store unavailable.
    }
  }

  function openAddonModal(
    product: Product,
    quantity: number,
    variant: ProductVariant | null = null,
  ) {
    if (sendInFlightRef.current) return;
    addonModalSendSeqRef.current = sendSeqRef.current;
    setAddonModalQuantity(quantity);
    setAddonModalVariant(variant);
    setAddonModalProduct(product);
  }

  function openEditDraftModal(line: DraftLine) {
    if (sendInFlightRef.current) return;
    editingDraftSendSeqRef.current = sendSeqRef.current;
    setEditingDraftLine(line);
  }

  function applyAuthenticatedSession(accessToken: string, loggedInUser: ServerUser) {
    authSessionSeqRef.current += 1;
    localStorage.setItem(TOKEN_KEY, accessToken);
    const suspended = suspendedSessionRef.current;
    if (suspended && suspended.ownerId === loggedInUser.id) {
      selectedTableIdRef.current = suspended.selectedTableId;
      setSelectedTableId(suspended.selectedTableId);
      setDraftsByTable(suspended.draftsByTable);
      sendAttemptsByTableRef.current = suspended.attempts;
      suspendedSessionRef.current = null;
    } else {
      if (suspended) {
        const hadDraft = Object.values(suspended.draftsByTable).some(
          (d) =>
            d.lines.length > 0 ||
            Boolean(d.orderNotes.trim()) ||
            Boolean(d.customerName.trim()) ||
            Boolean(d.customerPhone.trim()),
        );
        suspendedSessionRef.current = null;
        if (hadDraft) toast(t('draftDiscardedOnUserChange'));
      }
      const restored = loadDraftsFromStorage(loggedInUser.id);
      setDraftsByTable(restored);
      sendAttemptsByTableRef.current = {};
    }
    setSelectedPinUser(null);
    setPin('');
    setPinError('');
    activeUserIdRef.current = loggedInUser.id;
    knownReadyItemIdsRef.current = null;
    setPinRoster({ status: 'loading' });
    setUser(loggedInUser);
  }

  async function handleLogin(event: FormEvent) {
    event.preventDefault();
    if (!api) return;
    setLoginLoading(true);
    try {
      const res = await api.post('/api/auth/login', {
        email,
        password,
        remember_me: rememberMe,
      });
      applyAuthenticatedSession(res.data.access_token, res.data.user);
    } catch (error: unknown) {
      toastApiError(error, t('signInFailed'), apiErrorT);
    } finally {
      setLoginLoading(false);
    }
  }

  function appendPinDigit(digit: string) {
    setPinError('');
    setPin((prev) => (prev.length < 6 ? prev + digit : prev));
  }

  function backspacePin() {
    setPinError('');
    setPin((prev) => prev.slice(0, -1));
  }

  function clearPin() {
    setPinError('');
    setPin('');
  }

  async function handlePinLogin(event?: FormEvent) {
    event?.preventDefault();
    if (!api || !selectedPinUser || pin.length < 4 || loginLoading) return;
    setPinError('');
    setLoginLoading(true);
    try {
      const res = await api.post('/api/auth/pin-login', {
        user_id: selectedPinUser.id,
        pin,
        remember_me: rememberMe,
      });
      applyAuthenticatedSession(res.data.access_token, res.data.user);
    } catch (error: unknown) {
      const failure = parseLoginFailure(error);
      let msg = failure.message || t('signInFailed');
      if (failure.status === 401) {
        const remaining = failure.attemptsRemaining;
        if (remaining === 0) {
          msg = tAuth('lockedOut', { minutes: failure.lockoutMinutes ?? 15 });
        } else if (typeof remaining === 'number' && remaining < 4) {
          msg = `${tAuth('invalidCredentials')} ${tAuth('attemptsRemaining', { count: remaining })}`;
        } else {
          msg = tAuth('invalidCredentials');
        }
      } else if (failure.status === 429) {
        msg = tAuth('lockedOut', { minutes: failure.lockoutMinutes ?? 15 });
      } else if (failure.status === undefined) {
        msg = tAuth('connectionFailed');
      }
      setPinError(msg);
      setPin('');
    } finally {
      setLoginLoading(false);
    }
  }

  async function logout() {
    const currentId = activeUserIdRef.current;
    authSessionSeqRef.current += 1;
    pollAbortRef.current?.abort();
    try {
      await api?.post('/api/auth/logout');
    } catch {}
    localStorage.removeItem(TOKEN_KEY);
    if (currentId) clearDraftsStorage(currentId);
    suspendedSessionRef.current = null;
    sendAttemptsByTableRef.current = {};
    knownReadyItemIdsRef.current = null;
    setDraftsByTable({});
    setCurrentOrder(null);
    setSelectedTableId('');
    setUser(null);
  }

  function addDraftLine(
    product: Product,
    quantity: number,
    addons: Addon[],
    specialInstructions: string,
    variant: ProductVariant | null = null,
  ) {
    if (sendInFlightRef.current || !selectedTableId) return;
    const tableId = selectedTableId;
    updateTableDraft(tableId, (prev) => {
      const lineId = generateCartItemId(
        product.id,
        variant?.id ?? null,
        addons,
        specialInstructions,
      );
      const existing = prev.lines.find((line) => line.id === lineId);
      const lines = existing
        ? prev.lines.map((line) =>
            line.id === lineId ? { ...line, quantity: line.quantity + quantity } : line,
          )
        : [
            ...prev.lines,
            {
              id: lineId,
              product,
              quantity,
              addons,
              special_instructions: specialInstructions,
              variant,
            },
          ];
      return { ...prev, lines };
    });
  }

  function updateDraftLine(
    lineId: string,
    quantity: number,
    addons: Addon[],
    specialInstructions: string,
    variant: ProductVariant | null = null,
  ) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => {
      const target = prev.lines.find((line) => line.id === lineId);
      if (!target) return prev;
      const newId = generateCartItemId(
        target.product.id,
        (variant ?? target.variant)?.id ?? null,
        addons,
        specialInstructions,
      );
      if (newId === lineId) {
        return {
          ...prev,
          lines: prev.lines.map((line) =>
            line.id === lineId
              ? {
                  ...line,
                  quantity,
                  addons,
                  special_instructions: specialInstructions,
                  variant: variant ?? target.variant ?? null,
                }
              : line,
          ),
        };
      }
      const collision = prev.lines.find((line) => line.id === newId && line.id !== lineId);
      if (collision) {
        return {
          ...prev,
          lines: prev.lines
            .filter((line) => line.id !== lineId)
            .map((line) =>
              line.id === newId ? { ...line, quantity: line.quantity + quantity } : line,
            ),
        };
      }
      return {
        ...prev,
        lines: prev.lines.map((line) =>
          line.id === lineId
            ? {
                ...line,
                id: newId,
                quantity,
                addons,
                special_instructions: specialInstructions,
                variant: variant ?? target.variant ?? null,
              }
            : line,
        ),
      };
    });
  }

  function removeDraftLine(lineId: string) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      lines: prev.lines.filter((line) => line.id !== lineId),
    }));
  }

  function changeQty(lineId: string, delta: number) {
    if (sendInFlightRef.current || !selectedTableId) return;
    updateTableDraft(selectedTableId, (prev) => ({
      ...prev,
      lines: prev.lines
        .map((line) => (line.id === lineId ? { ...line, quantity: line.quantity + delta } : line))
        .filter((line) => line.quantity > 0),
    }));
  }

  function handleRepeatOrderItem(item: ServerOrderItem) {
    const product = products.find((p) => String(p.id) === String(item.product_id));
    if (!product) {
      toast.error(t('productUnavailable'));
      return;
    }
    const parsedVar = parseVariantSelectionName(item.variant_selection);
    const variantId = item.variant_id || parsedVar?.id;
    const variant =
      (variantId
        ? product.variants?.find((v) => String(v.id) === String(variantId))
        : undefined) ??
      (parsedVar?.name
        ? product.variants?.find((v) => v.name === parsedVar.name)
        : undefined) ??
      null;

    const allAddons: Addon[] = (product.addon_groups || []).flatMap((g) => g.addons || []);
    const matchedAddons: Addon[] = [];
    for (const rawAddon of item.addons || []) {
      const aid = rawAddon.addon_id ?? rawAddon.id;
      const found =
        (aid != null ? allAddons.find((a) => String(a.id) === String(aid)) : undefined) ||
        (rawAddon.name ? allAddons.find((a) => a.name === rawAddon.name) : undefined);
      if (found) {
        matchedAddons.push({ ...found, quantity: rawAddon.quantity || 1 });
      }
    }
    addDraftLine(product, 1, matchedAddons, item.special_instructions || '', variant);
    toast.success(t('itemRepeated', { name: product.name }));
  }

  async function ensureCustomer(
    submittedName: string,
    submittedPhone: string,
    matchedId: string | null,
    token: string,
    isCurrent: () => boolean,
  ): Promise<string | null> {
    if (matchedId) return matchedId;
    if (!api) return null;
    const name = submittedName.trim();
    const rawPhone = submittedPhone.trim();
    if (!name && !rawPhone) return null;
    let normalizedPhone: string | undefined = undefined;
    if (rawPhone) {
      const parsed = regional?.country ? parsePhone(rawPhone, regional.country) : null;
      normalizedPhone = parsed ? parsed.e164 : rawPhone;
      try {
        const lookup = await api.get('/api/crm/lookup', {
          params: { phone: normalizedPhone },
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!isCurrent()) throw new Error('Session changed');
        if (lookup.data.found && lookup.data.customer?.id) return lookup.data.customer.id;
      } catch {
        if (!isCurrent()) throw new Error('Session changed');
      }
    }
    if (!isCurrent()) throw new Error('Session changed');
    const fallbackName = name || t('guestFallbackName', { last4: rawPhone.slice(-4) });
    const res = await api.post(
      '/api/customers',
      { name: fallbackName, phone: normalizedPhone || undefined },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!isCurrent()) throw new Error('Session changed');
    return res.data.customer?.id || null;
  }

  async function printKotForOrder(
    orderId: number,
    orderForPrint: Record<string, unknown>,
    token: string,
    isCurrent: () => boolean,
  ) {
    if (!api || !isCurrent()) return;
    try {
      await api.post(
        '/api/printers/print-kot',
        { orderId, items: orderForPrint.items },
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch (printError: unknown) {
      if (!isCurrent()) return;
      const status = axios.isAxiosError(printError) ? printError.response?.status : undefined;
      const errorCode = axios.isAxiosError(printError)
        ? (printError.response?.data as { code?: unknown } | undefined)?.code
        : undefined;
      if (status === 400 || (status === 403 && errorCode === 'KOT_PRINTING_DISABLED')) return;
      toastApiError(printError, t('kotPrintFailed'), apiErrorT);
    }
  }

  // Stays quiet on 400 (no printer configured) and 403 (bill printing disabled in Settings).
  async function printOrderSlipForRush(
    orderId: number,
    token: string,
    isCurrent: () => boolean,
  ) {
    if (!api || !isCurrent()) return;
    try {
      await api.post(
        '/api/printers/print-bill',
        { orderId },
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch (printError: unknown) {
      if (!isCurrent()) return;
      const status = axios.isAxiosError(printError) ? printError.response?.status : undefined;
      const errorCode = axios.isAxiosError(printError)
        ? (printError.response?.data as { code?: unknown } | undefined)?.code
        : undefined;
      if (status === 400 || (status === 403 && errorCode === 'BILL_PRINTING_DISABLED')) return;
      toastApiError(printError, t('billPrintFailed'), apiErrorT);
    }
  }

  async function handlePrintBillOnDemand() {
    if (!api || !currentOrder || busyActionId) return;
    setBusyActionId('print-bill');
    try {
      await api.post('/api/printers/print-bill', { orderId: currentOrder.id });
      toast.success(t('billSentToPrinter'));
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 403) {
        toast.error(t('billPrintingDisabled'));
      } else {
        toastApiError(error, t('billPrintFailed'), apiErrorT);
      }
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleServeItem(item: ServerOrderItem) {
    if (!api || !currentOrder || busyActionId) return;
    setBusyActionId(`serve-${item.id}`);
    try {
      const { data } = await api.patch(`/api/orders/${currentOrder.id}/items/${item.id}/serve`);
      if (data?.order) {
        if (['completed', 'cancelled'].includes(data.order.status)) {
          setCurrentOrder(null);
        } else {
          setCurrentOrder(data.order);
        }
      }
      toast.success(t('itemMarkedServed'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleServeAllReady() {
    if (!api || !currentOrder || busyActionId) return;
    setBusyActionId('serve-all');
    try {
      const { data } = await api.patch(`/api/orders/${currentOrder.id}/status`, {
        status: 'served',
        mark_ready_items_served: true,
      });
      if (data?.order) {
        if (['completed', 'cancelled'].includes(data.order.status)) {
          setCurrentOrder(null);
        } else {
          setCurrentOrder(data.order);
        }
      }
      toast.success(t('allReadyMarkedServed'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleCancelPendingItemConfirmed() {
    if (!api || !currentOrder || !confirmCancelItem) return;
    const targetItem = confirmCancelItem;
    setConfirmCancelItem(null);
    setBusyActionId(`cancel-${targetItem.id}`);
    try {
      const { data } = await api.patch(
        `/api/orders/${currentOrder.id}/items/${targetItem.id}/cancel`,
        { reason: '' },
      );
      if (data?.order) {
        if (data.order.status === 'cancelled') setCurrentOrder(null);
        else setCurrentOrder(data.order);
      }
      toast.success(t('itemCancelled'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleManagerPinConfirm({ pin: overridePin, reason }: { pin: string; reason: string }) {
    if (!api || !managerPinAction) return;
    setManagerPinError('');
    setManagerPinBusy(true);
    try {
      if (managerPinAction.kind === 'void_item') {
        const { data } = await api.patch(
          `/api/orders/${managerPinAction.orderId}/items/${managerPinAction.itemId}/cancel`,
          { override_pin: overridePin, reason },
        );
        if (data?.order) {
          if (data.order.status === 'cancelled') setCurrentOrder(null);
          else setCurrentOrder(data.order);
        }
        toast.success(t('itemVoided'));
      } else {
        await api.patch(`/api/orders/${managerPinAction.orderId}/status`, {
          status: 'cancelled',
          override_pin: overridePin,
          reason,
        });
        setCurrentOrder(null);
        toast.success(t('orderCancelled'));
      }
      setManagerPinAction(null);
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      const msg = axios.isAxiosError(error)
        ? (error.response?.data as { error?: string } | undefined)?.error
        : undefined;
      setManagerPinError(msg || t('actionFailed'));
    } finally {
      setManagerPinBusy(false);
    }
  }

  async function handleCancelOrderConfirmed() {
    if (!api || !confirmCancelOrder) return;
    const ord = confirmCancelOrder;
    setConfirmCancelOrder(null);
    setBusyActionId('cancel-order');
    try {
      await api.patch(`/api/orders/${ord.id}/status`, { status: 'cancelled' });
      setCurrentOrder(null);
      toast.success(t('orderCancelled'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 400 || status === 403) {
        setManagerPinError('');
        setManagerPinAction({
          kind: 'cancel_order',
          orderId: ord.id,
          orderNumber: ord.order_number,
        });
      } else {
        toastApiError(error, t('actionFailed'), apiErrorT);
      }
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleConvertToTakeaway() {
    if (!api || !currentOrder || busyActionId) return;
    setBusyActionId('convert-takeaway');
    try {
      await api.patch(`/api/orders/${currentOrder.id}/convert-to-takeaway`);
      toast.success(t('convertedToTakeaway'));
      setCurrentOrder(null);
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleMarkTableAvailable(tableId: string) {
    if (!api || busyActionId) return;
    setBusyActionId(`avail-${tableId}`);
    try {
      await api.patch(`/api/tables/${tableId}/status`, { status: 'available' });
      toast.success(t('tableMarkedAvailable'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleHoldDraft() {
    if (!api || !selectedTableId || selectedTableId === TAKEAWAY_KEY || currentDraft.lines.length === 0) {
      return;
    }
    setBusyActionId('hold');
    try {
      await api.post('/api/held-orders', {
        tableId: selectedTableId,
        items: currentDraft.lines,
        customerId: currentDraft.customerMatch?.id ?? null,
        guestCount: currentDraft.guestCount,
        orderNotes: currentDraft.orderNotes,
      });
      updateTableDraft(selectedTableId, () => emptyTableDraft());
      toast.success(t('tableHeldSuccess'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleResumeHeld() {
    if (!api || !selectedTableId) return;
    const held = heldOrdersByTable.get(selectedTableId);
    if (!held) return;
    setBusyActionId('resume-held');
    try {
      await api.delete(`/api/held-orders/${encodeURIComponent(selectedTableId)}`, {
        params: { heldOrderId: held.id },
      });
      updateTableDraft(selectedTableId, (prev) => ({
        ...prev,
        lines: held.items || [],
        orderNotes: held.orderNotes || '',
        guestCount: held.guestCount || 1,
        heldOrderId: null,
      }));
      toast.success(t('heldResumed'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleDiscardHeld() {
    if (!api || !selectedTableId) return;
    const held = heldOrdersByTable.get(selectedTableId);
    if (!held) return;
    setBusyActionId('discard-held');
    try {
      await api.delete(`/api/held-orders/${encodeURIComponent(selectedTableId)}`, {
        params: { heldOrderId: held.id },
      });
      toast.success(t('heldDiscarded'));
      await loadTablesAndHeld({ allowWhileSending: true }).catch(() => {});
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    } finally {
      setBusyActionId(null);
    }
  }

  async function ensureOrderBills(orderId: number): Promise<{ primary: Bill; all: Bill[] } | null> {
    if (!api) return null;
    try {
      const { data } = await api.get(`/api/bills/order/${orderId}`);
      if (data?.bill) {
        const orderBills: Bill[] = Array.isArray(data.bill.order?.bills) && data.bill.order.bills.length > 0
          ? data.bill.order.bills
          : [data.bill];
        return { primary: data.bill, all: orderBills };
      }
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status !== 404) {
        toastApiError(error, t('actionFailed'), apiErrorT);
        return null;
      }
    }
    try {
      const { data } = await api.post('/api/bills/generate', { order_id: orderId });
      if (data?.bill) {
        const refreshed = await api.get(`/api/bills/${data.bill.id}`).catch(() => ({ data }));
        const fullBill: Bill = refreshed.data?.bill ?? data.bill;
        return { primary: fullBill, all: [fullBill] };
      }
    } catch (error) {
      toastApiError(error, t('actionFailed'), apiErrorT);
    }
    return null;
  }

  async function handleOpenSplitCheck() {
    if (!currentOrder || busyActionId) return;
    setBusyActionId('split-check');
    try {
      const result = await ensureOrderBills(currentOrder.id);
      if (!result) return;
      const targetBill =
        result.all.find((b) => b.payment_status !== 'paid' && Number(b.balance ?? b.total) > 0) ||
        result.primary;
      const orderForSplit = (result.primary as unknown as { order?: Order }).order ||
        (currentOrder as unknown as Order);
      setSplitModalState({ bill: targetBill, order: orderForSplit });
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleOpenPayment() {
    if (!currentOrder || busyActionId) return;
    setBusyActionId('open-payment');
    try {
      const result = await ensureOrderBills(currentOrder.id);
      if (!result) return;
      setPaymentModalBills(result.all);
    } finally {
      setBusyActionId(null);
    }
  }

  async function sendDraft() {
    const isTakeaway = selectedTableId === TAKEAWAY_KEY;
    if (
      !api ||
      !selectedTableId ||
      (!isTakeaway && orderLoadedTableIdRef.current !== selectedTableId) ||
      currentDraft.lines.length === 0 ||
      sendInFlightRef.current
    ) {
      return;
    }
    const requestToken = localStorage.getItem(TOKEN_KEY);
    const requestSession = authSessionSeqRef.current;
    const requestOwner = user?.id;
    if (!requestToken || !requestOwner) return;
    const isCurrent = () =>
      authSessionSeqRef.current === requestSession &&
      localStorage.getItem(TOKEN_KEY) === requestToken;

    const snapshotTable = isTakeaway
      ? null
      : tables.find((table) => table.id === selectedTableId) || null;
    const candidateSnapshot: SendSnapshot = {
      tableId: selectedTableId,
      tableName: snapshotTable ? snapshotTable.name || snapshotTable.number : undefined,
      isTakeaway,
      orderId: isTakeaway ? null : (currentOrder?.id ?? null),
      orderCustomer: isTakeaway ? null : (currentOrder?.customer ?? null),
      existingItemIds: new Set((currentOrder?.items || []).map((item) => item.id)),
      draftLines: currentDraft.lines.map((line) => ({
        ...line,
        addons: line.addons.map((addon) => ({ ...addon })),
      })),
      customerId: currentDraft.customerMatch?.id ?? null,
      customerName: currentDraft.customerName.trim(),
      customerPhone: currentDraft.customerPhone.trim(),
      orderNotes: currentDraft.orderNotes,
      guestCount: currentDraft.guestCount || 1,
      heldOrderId: currentDraft.heldOrderId,
      printBillWithKot: billPrintingEnabled && rushPrintBillWithKot,
    };

    const signature = sendAttemptSignature(
      candidateSnapshot.tableId,
      candidateSnapshot.draftLines,
      candidateSnapshot.customerName,
      candidateSnapshot.customerPhone,
      candidateSnapshot.orderNotes,
      candidateSnapshot.guestCount,
    );
    const existingAttempt = sendAttemptsByTableRef.current[candidateSnapshot.tableId];
    if (!existingAttempt || existingAttempt.signature !== signature) {
      sendAttemptsByTableRef.current[candidateSnapshot.tableId] = {
        signature,
        nonce: createPaymentIdempotencyKey(),
        snapshot: candidateSnapshot,
      };
    }
    const { nonce, snapshot } = sendAttemptsByTableRef.current[candidateSnapshot.tableId];
    const requestTableId = snapshot.requestTableId ?? snapshot.tableId;
    const idempotencyKey = `server-app-${requestTableId}-${nonce}`;

    sendSeqRef.current += 1;
    orderLoadSeqRef.current += 1;
    cancelPendingCustomerLookup();
    sendInFlightRef.current = true;
    setSending(true);
    try {
      const customerId = snapshot.orderId
        ? null
        : await ensureCustomer(
            snapshot.customerName,
            snapshot.customerPhone,
            snapshot.customerId,
            requestToken,
            isCurrent,
          );
      if (!isCurrent()) return;

      const items = snapshot.draftLines.map((line) => cartItemToOrderItem(line));
      const specialInstructions = snapshot.orderNotes.trim() || undefined;
      let orderId: number;
      let rawOrder: Record<string, unknown>;
      let newItems: ServerOrderItem[];

      if (snapshot.orderId) {
        const { data } = await api.post(
          `/api/orders/${snapshot.orderId}/items`,
          { items, special_instructions: specialInstructions },
          {
            headers: { 'Idempotency-Key': idempotencyKey, Authorization: `Bearer ${requestToken}` },
          },
        );
        orderId = data.order.id;
        rawOrder = data.order;
        newItems =
          Array.isArray(data.added_items) && data.added_items.length > 0
            ? data.added_items
            : (data.order.items || []).filter(
                (item: ServerOrderItem) => !snapshot.existingItemIds.has(item.id),
              );
      } else {
        const { data } = await api.post(
          '/api/orders',
          {
            table_id: snapshot.isTakeaway ? null : requestTableId,
            customer_id: customerId,
            type: snapshot.isTakeaway ? 'takeaway' : 'dine_in',
            guest_count: snapshot.isTakeaway ? undefined : snapshot.guestCount,
            special_instructions: specialInstructions,
            items,
          },
          { headers: { 'Idempotency-Key': idempotencyKey } },
        );
        orderId = data.order.id;
        rawOrder = data.order;
        newItems = data.order.items || [];
      }

      if (!isCurrent()) return;
      if (sendAttemptsByTableRef.current[snapshot.tableId]?.nonce === nonce) {
        delete sendAttemptsByTableRef.current[snapshot.tableId];
      }

      const submittedQtyById = new Map(snapshot.draftLines.map((line) => [line.id, line.quantity]));
      updateTableDraft(snapshot.tableId, (prev) => {
        const remainingLines = prev.lines.flatMap((line) => {
          const ackedQty = submittedQtyById.get(line.id);
          if (ackedQty === undefined) return [line];
          const remainingQty = line.quantity - ackedQty;
          return remainingQty > 0 ? [{ ...line, quantity: remainingQty }] : [];
        });
        return {
          ...prev,
          lines: remainingLines,
          orderNotes: prev.orderNotes === snapshot.orderNotes ? '' : prev.orderNotes,
          ...(snapshot.isTakeaway && remainingLines.length === 0
            ? { customerName: '', customerPhone: '', customerMatch: null }
            : {}),
        };
      });

      if (selectedTableIdRef.current === snapshot.tableId && !snapshot.isTakeaway) {
        setCurrentOrder(rawOrder as unknown as ServerOrder);
        orderLoadedTableIdRef.current = snapshot.tableId;
        setOrderLoadedTableId(snapshot.tableId);
      }
      setMobileCartOpen(false);
      await Promise.all([
        loadTablesAndHeld({ allowWhileSending: true }),
        !snapshot.isTakeaway
          ? loadOrder(snapshot.tableId, { allowWhileSending: true })
          : Promise.resolve(),
      ]).catch(() => {});
      if (!isCurrent()) return;
      toast.success(
        snapshot.isTakeaway
          ? t('takeawayOrderSent', { number: String(rawOrder.order_number || orderId) })
          : t('orderSent'),
      );

      const enrichedOrder = {
        ...rawOrder,
        table: snapshot.tableName ? { name: snapshot.tableName } : undefined,
        customer:
          snapshot.orderCustomer ||
          (snapshot.customerName ? { name: snapshot.customerName } : undefined),
      };
      // Default: print KOT only; only sequence bill printing during opt-in rush-hour mode.
      void (async () => {
        await printKotForOrder(
          orderId,
          { ...enrichedOrder, items: newItems },
          requestToken,
          isCurrent,
        );
        if (snapshot.printBillWithKot && isCurrent()) {
          await printOrderSlipForRush(orderId, requestToken, isCurrent);
        }
      })();
    } catch (error: unknown) {
      if (isCurrent()) toastApiError(error, t('couldNotSendOrder'), apiErrorT);
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  }

  const activeTable =
    selectedTableId && selectedTableId !== TAKEAWAY_KEY
      ? tables.find((table) => table.id === selectedTableId) || null
      : null;

  const draftQuantities = useMemo(() => {
    const quantities = new Map<string, number>();
    for (const line of currentDraft.lines) {
      quantities.set(line.product.id, (quantities.get(line.product.id) || 0) + line.quantity);
    }
    return quantities;
  }, [currentDraft.lines]);
  const draftItemCount = getDraftLineCount(currentDraft);
  const draftTotal = calculateDraftTotal(currentDraft.lines);

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-brand border-t-transparent" />
      </div>
    );
  }

  if (disabled) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground">
        <Smartphone size={44} className="text-muted-foreground" />
        <h1 className="text-lg font-semibold">{t('disabledTitle')}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{t('disabledHint')}</p>
      </div>
    );
  }

  if (!user) {
    const activeSignInMode =
      pinUsers.length > 0 && (signInMode ?? 'pin') === 'pin' && !email && !password
        ? 'pin'
        : 'password';
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-sm">
          <div className="mb-6 text-center">
            <UserRound size={42} className="mx-auto mb-3 text-brand" />
            <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t('loginSubtitle')}</p>
          </div>

          {pinUsers.length > 0 && (
            <div
              data-testid="signin-mode-toggle"
              role="tablist"
              aria-label={tAuth('signIn')}
              className="mb-5 grid grid-cols-2 gap-1 rounded-xl border border-border bg-muted p-1"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeSignInMode === 'pin'}
                data-testid="signin-mode-pin"
                onClick={() => {
                  setSignInMode('pin');
                  setEmail('');
                  setPassword('');
                  setPinError('');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-all ${
                  activeSignInMode === 'pin'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <KeyRound className="size-4 shrink-0" />
                <span className="truncate">{tAuth('quickSwitchTitle')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSignInMode === 'password'}
                data-testid="signin-mode-password"
                onClick={() => {
                  setSignInMode('password');
                  setSelectedPinUser(null);
                  setPin('');
                  setPinError('');
                }}
                className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium transition-all ${
                  activeSignInMode === 'password'
                    ? 'bg-card text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Mail className="size-4 shrink-0" />
                <span className="truncate">{tAuth('password')}</span>
              </button>
            </div>
          )}

          {activeSignInMode === 'pin' ? (
            <div data-testid="pin-user-picker" className="space-y-4">
              <div className="flex items-center gap-2">
                <KeyRound size={18} className="text-brand" />
                <div>
                  <h2 className="text-sm font-semibold text-foreground">
                    {tAuth('quickSwitchTitle')}
                  </h2>
                  <p className="text-xs text-muted-foreground">{tAuth('quickSwitchSubtitle')}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {pinUsers.map((u) => {
                  const isSelected = selectedPinUser?.id === u.id;
                  const roleKey = ROLE_LABEL_KEYS[u.role];
                  const roleLabel = roleKey ? tStaff(roleKey) : u.role;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      data-testid={`pin-user-tile-${u.id}`}
                      onClick={() => {
                        setSelectedPinUser(u);
                        setPin('');
                        setPinError('');
                      }}
                      className={`flex items-center gap-2.5 rounded-xl border p-2.5 text-start transition-all ${
                        isSelected
                          ? 'border-brand bg-brand-light dark:bg-[var(--color-brand-light)] ring-2 ring-brand/30'
                          : 'border-border hover:border-brand/50 hover:bg-muted/60'
                      }`}
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand/15 text-brand dark:text-indigo-300">
                        <UserRound size={16} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-foreground">{u.name}</p>
                        <p className="truncate text-xs text-slate-700 dark:text-slate-300">
                          {roleLabel}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              {selectedPinUser && (
                <form
                  onSubmit={handlePinLogin}
                  data-testid="pin-login-form"
                  className="space-y-3 border-t border-border pt-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-muted-foreground">
                      {tAuth('enterPinFor', { name: selectedPinUser.name })}
                    </span>
                    <span className="font-mono text-xs text-muted-foreground">{pin.length}/6</span>
                  </div>

                  <input
                    type="password"
                    inputMode="numeric"
                    pattern="\d*"
                    maxLength={6}
                    dir="ltr"
                    autoFocus
                    data-testid="pin-login-input"
                    value={pin}
                    onChange={(e) => {
                      setPinError('');
                      setPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="••••"
                    className="h-11 w-full rounded-lg border border-input bg-card px-3 text-center font-mono text-lg tracking-[0.5em] text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  />

                  <div className="grid grid-cols-3 gap-2" dir="ltr">
                    {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                      <button
                        key={digit}
                        type="button"
                        data-testid={`pin-pad-digit-${digit}`}
                        onClick={() => appendPinDigit(digit)}
                        className="h-11 rounded-lg border border-border bg-muted/50 text-base font-semibold text-foreground transition-colors hover:bg-muted"
                      >
                        {digit}
                      </button>
                    ))}
                    <button
                      type="button"
                      data-testid="pin-pad-clear"
                      onClick={clearPin}
                      className="h-11 rounded-lg border border-border bg-muted/50 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted"
                    >
                      {tCommon('clear')}
                    </button>
                    <button
                      type="button"
                      data-testid="pin-pad-digit-0"
                      onClick={() => appendPinDigit('0')}
                      className="h-11 rounded-lg border border-border bg-muted/50 text-base font-semibold text-foreground transition-colors hover:bg-muted"
                    >
                      0
                    </button>
                    <button
                      type="button"
                      data-testid="pin-pad-backspace"
                      onClick={backspacePin}
                      aria-label={tCommon('delete')}
                      className="flex h-11 items-center justify-center rounded-lg border border-border bg-muted/50 text-muted-foreground transition-colors hover:bg-muted"
                    >
                      <Delete size={16} />
                    </button>
                  </div>

                  {pinError && (
                    <p
                      role="alert"
                      data-testid="pin-login-error"
                      className="text-center text-xs font-medium text-destructive"
                    >
                      {pinError}
                    </p>
                  )}

                  <label className="flex items-center gap-2 text-sm text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(event) => setRememberMe(event.target.checked)}
                      className="rounded border-border text-brand focus:ring-brand"
                    />
                    {tAuth('rememberMe')}
                  </label>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      data-testid="pin-login-cancel"
                      onClick={() => {
                        setSelectedPinUser(null);
                        setPin('');
                        setPinError('');
                      }}
                      className="flex-1 rounded-lg border border-border py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                    >
                      {tCommon('cancel')}
                    </button>
                    <button
                      type="submit"
                      data-testid="pin-login-submit"
                      disabled={loginLoading || pin.length < 4}
                      className="flex-1 rounded-lg bg-brand py-2.5 text-sm font-semibold text-white transition-colors hover:bg-brand/90 disabled:opacity-50"
                    >
                      {loginLoading ? tAuth('signingIn') : tAuth('signIn')}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            <form onSubmit={handleLogin} className="space-y-3">
              <input
                value={email}
                onFocus={() => setSignInMode('password')}
                onChange={(event) => setEmail(event.target.value)}
                type="email"
                dir="ltr"
                placeholder={t('emailPlaceholder')}
                required
                className="h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
              />
              <input
                value={password}
                onFocus={() => setSignInMode('password')}
                onChange={(event) => setPassword(event.target.value)}
                type="password"
                placeholder={tAuth('password')}
                required
                className="h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
              />
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={(event) => setRememberMe(event.target.checked)}
                  className="rounded border-border text-brand focus:ring-brand"
                />
                {tAuth('rememberMe')}
              </label>
              <button
                disabled={loginLoading}
                className="h-11 w-full rounded-lg bg-brand font-semibold text-white disabled:opacity-60"
              >
                {loginLoading ? tAuth('signingIn') : tAuth('signIn')}
              </button>
            </form>
          )}

          {pinUsers.length === 0 && (
            <div className="mt-4 space-y-2 text-center text-xs text-muted-foreground">
              <p role="status">
                {pinRoster.status === 'loading'
                  ? tCommon('loading')
                  : pinRoster.status === 'error'
                    ? tStaff('failedToLoad')
                    : t('pinRosterEmpty')}
              </p>
              {pinRoster.status === 'error' && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setPinRoster({ status: 'loading' });
                    setPinRosterAttempt((attempt) => attempt + 1);
                  }}
                >
                  {tSettings('retry')}
                </Button>
              )}
              {pinRoster.status === 'ready' && <p>{tStaff('pinHint')}</p>}
            </div>
          )}
          <p className="mt-4 text-center text-xs text-muted-foreground">{t('loginHint')}</p>
        </div>
      </div>
    );
  }

  const tablesPanelNode = (
    <ServerTablesPanel
      tables={tables}
      selectedTableId={selectedTableId}
      draftsByTable={draftsByTable}
      heldOrdersByTable={heldOrdersByTable}
      apiClient={api}
      disabled={sending}
      canManageTables={canManageTables}
      activeFilter={tableFilter}
      onFilterChange={setTableFilter}
      formatPrice={(amount) => money(amount, regional)}
      onSelectTable={selectTable}
      onMarkTableAvailable={handleMarkTableAvailable}
      onFloorplanRefresh={() => loadTablesAndHeld().catch(() => {})}
      viewMode={tablesViewMode}
      onViewModeChange={setTablesViewMode}
    />
  );

  const ticketPanelNode = (
    <ServerTicketPanel
      selectedTableId={selectedTableId}
      activeTable={activeTable}
      currentOrder={currentOrder}
      orderLoaded={orderLoadedTableId === selectedTableId}
      tableDraft={currentDraft}
      heldOrder={selectedTableId ? (heldOrdersByTable.get(selectedTableId) ?? null) : null}
      customerResults={customerResults}
      customerSearched={customerSearched}
      sending={sending}
      busyActionId={busyActionId}
      kdsEnabled={kdsEnabled}
      billPrintingEnabled={billPrintingEnabled}
      rushPrintBillWithKot={rushPrintBillWithKot}
      splitChecksEnabled={splitChecksEnabled}
      canMoveTable={canMoveTable}
      canCreateOrders={canCreateOrders}
      canUpdateStatus={canUpdateStatus}
      canCancelItems={canCancelItems}
      canVoidItems={canVoidItems}
      canUpdateOrderCustomer={canUpdateOrderCustomer}
      canManageTables={canManageTables}
      canManageHeldOrders={canManageHeldOrders}
      canReadBills={canReadBills}
      canGenerateBills={canGenerateBills}
      canTakePayment={canTakePayment}
      formatPrice={(amount) => money(amount, regional)}
      onMoveTable={() => {
        if (sendInFlightRef.current) return;
        setMobileCartOpen(false);
        setMoveTableModalOpen(true);
      }}
      onConvertToTakeaway={handleConvertToTakeaway}
      onMarkTableAvailable={() => activeTable && handleMarkTableAvailable(activeTable.id)}
      onCustomerPhoneChange={handleCustomerPhoneChange}
      onCustomerNameChange={handleCustomerNameChange}
      onSelectCustomer={handleSelectCustomer}
      onClearCustomer={handleClearCustomer}
      onGuestCountChange={(count) =>
        selectedTableId && updateTableDraft(selectedTableId, (prev) => ({ ...prev, guestCount: count }))
      }
      onOrderNotesChange={handleOrderNotesChange}
      onAppendQuickNote={handleAppendQuickNote}
      onChangeQty={changeQty}
      onEditDraftLine={openEditDraftModal}
      onRemoveDraftLine={removeDraftLine}
      onRepeatOrderItem={handleRepeatOrderItem}
      onServeItem={handleServeItem}
      onServeAllReady={handleServeAllReady}
      onCancelPendingItem={(item) => setConfirmCancelItem(item)}
      onVoidItem={(item) => {
        if (!currentOrder) return;
        setManagerPinError('');
        setManagerPinAction({
          kind: 'void_item',
          orderId: currentOrder.id,
          itemId: item.id,
          label: item.product_name,
        });
      }}
      onCancelOrder={() => currentOrder && setConfirmCancelOrder(currentOrder)}
      onHoldDraft={handleHoldDraft}
      onResumeHeld={handleResumeHeld}
      onDiscardHeld={handleDiscardHeld}
      onOpenBillPreview={() => setBillPreviewOpen(true)}
      onPrintBill={handlePrintBillOnDemand}
      onOpenSplitCheck={handleOpenSplitCheck}
      onOpenPayment={handleOpenPayment}
      onToggleRushPrintBillWithKot={handleToggleRushPrintBillWithKot}
      onSendDraft={sendDraft}
    />
  );

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-background text-foreground">
      <header className="shrink-0 border-b border-border bg-card/95 px-3 py-2 backdrop-blur">
        <div className="flex items-center gap-2">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand text-white">
            <ChefHat size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-sm font-bold sm:text-base">{t('title')}</h1>
              <span className="hidden truncate rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground sm:inline-block">
                {user.name}
              </span>
              {lastSyncedAt && !offlineWarning && (
                <span className="hidden text-[10px] text-muted-foreground xl:inline-block">
                  <Ltr>{lastSyncedAt}</Ltr>
                </span>
              )}
              {offlineWarning && (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-950/50 dark:text-red-300">
                  <WifiOff size={11} />
                  {t('offlineBadge')}
                </span>
              )}
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {selectedTableId === TAKEAWAY_KEY
                ? t('quickTakeaway')
                : activeTable
                  ? t('tableLabel', { name: activeTable.name ?? String(activeTable.number) })
                  : t('selectTable')}
            </p>
          </div>

          {totalReadyCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setTableFilter('ready');
                setTablesDrawerOpen(true);
                setMobileTab('tables');
              }}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
            >
              <Bell size={15} />
              <span>{t('readyCountBadge', { count: totalReadyCount })}</span>
            </button>
          )}

          {/* Portrait tablet tables drawer trigger */}
          <button
            type="button"
            onClick={() => setTablesDrawerOpen(true)}
            className="hidden h-10 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-semibold text-foreground hover:bg-muted md:inline-flex lg:hidden"
          >
            <LayoutGrid size={16} />
            {t('tables')}
          </button>

          {billPrintingEnabled && (
            <button
              type="button"
              disabled={sending}
              aria-pressed={rushPrintBillWithKot}
              data-testid="server-app-rush-bill-toggle"
              onClick={handleToggleRushPrintBillWithKot}
              title={
                rushPrintBillWithKot ? t('rushBillPrintOnToast') : t('rushBillPrintOffToast')
              }
              aria-label={t('rushBillModeShort')}
              className={`inline-flex h-10 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                rushPrintBillWithKot
                  ? 'border-amber-500 bg-amber-500 text-white shadow-sm hover:bg-amber-600'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground'
              }`}
            >
              <Zap size={15} className={rushPrintBillWithKot ? 'fill-current' : 'text-amber-500'} />
              <span className="hidden sm:inline">{t('rushBillHeaderLabel')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleCycleTileSize}
            title={t('tileSizeToggle')}
            className="hidden h-10 min-w-10 items-center justify-center rounded-lg border border-border px-2 text-xs font-bold uppercase text-muted-foreground hover:text-foreground sm:inline-flex"
          >
            <Ltr>{tileSize === 'small' ? 'S' : tileSize === 'medium' ? 'M' : 'L'}</Ltr>
          </button>

          <button
            type="button"
            disabled={sending}
            onClick={handleRefresh}
            aria-label={tSettings('refresh')}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <RefreshCw size={16} />
          </button>
          <button
            type="button"
            disabled={sending}
            onClick={lockOrSwitchUser}
            aria-label={t('switchWaiter')}
            title={t('switchWaiter')}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            <ArrowLeftRight size={16} />
          </button>
          <button
            type="button"
            data-testid="server-app-change-credentials-button"
            disabled={sending}
            onClick={() => setCredentialsOpen(true)}
            aria-label={tAuth('changePasswordAndPin')}
            title={tAuth('changePasswordAndPin')}
            className="hidden h-10 w-10 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground disabled:opacity-50 sm:flex"
          >
            <KeyRound size={16} />
          </button>
          <button
            type="button"
            onClick={logout}
            aria-label={tNav('logout')}
            className="flex h-10 w-10 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground"
          >
            <LogOut size={16} />
          </button>
        </div>

        {/* Phone view switcher */}
        <div className="mt-2 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1 md:hidden">
          <button
            type="button"
            onClick={() => setMobileTab('tables')}
            className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
              mobileTab === 'tables' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'
            }`}
          >
            {t('tables')}
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('menu')}
            className={`rounded-md py-1.5 text-xs font-semibold transition-colors ${
              mobileTab === 'menu' ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground'
            }`}
          >
            {t('menuTab')}
          </button>
        </div>
      </header>

      {tablesLoaded && tables.length === 0 && selectedTableId !== TAKEAWAY_KEY ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <LayoutGrid size={44} className="text-muted-foreground" />
          <h2 className="text-lg font-semibold">{t('noTablesTitle')}</h2>
          <p className="max-w-sm text-sm text-muted-foreground">{t('noTablesHint')}</p>
          <Button onClick={() => selectTable(TAKEAWAY_KEY)}>{t('quickTakeaway')}</Button>
        </div>
      ) : (
        <main className="grid min-h-0 flex-1 gap-2.5 overflow-hidden p-2.5 md:grid-cols-[minmax(0,1fr)_330px] lg:grid-cols-[270px_minmax(0,1fr)_350px] xl:grid-cols-[300px_minmax(0,1fr)_380px]">
          {/* Tables panel: visible permanently on lg+, toggled on phone */}
          <section
            className={`${
              mobileTab === 'tables' ? 'flex' : 'hidden'
            } min-h-0 min-w-0 flex-col rounded-xl border border-border bg-card p-2.5 lg:flex`}
          >
            {tablesPanelNode}
          </section>

          {/* Menu panel */}
          <section
            className={`${
              mobileTab === 'menu' ? 'flex' : 'hidden'
            } min-h-0 min-w-0 flex-col rounded-xl border border-border bg-card p-2.5 md:flex`}
          >
            <ProductGrid
              categories={categories}
              products={products}
              selectedCategory={selectedCategoryId}
              setSelectedCategory={setSelectedCategoryId}
              search={query}
              setSearch={setQuery}
              currency={regional?.currency || ''}
              categorySort={regional?.category_sort}
              itemSort={regional?.item_sort}
              disabled={sending}
              onProductClick={(product, qty) => {
                if (sendInFlightRef.current) return;
                if (productNeedsCustomizer(product)) {
                  openAddonModal(product, qty, null);
                } else addDraftLine(product, qty, [], '');
              }}
              onCustomizeProduct={(product, qty) => openAddonModal(product, qty, null)}
              onScannedVariant={(product, variant, qty) => {
                if (sendInFlightRef.current) return;
                if (scannedVariantNeedsCustomizer(product, variant)) {
                  openAddonModal(product, qty, variant);
                } else addDraftLine(product, qty, [], '', variant);
              }}
              onScaledProduct={(product, qty) => {
                if (sendInFlightRef.current) return;
                addDraftLine(product, qty, [], '');
              }}
              cartQuantities={draftQuantities}
              formatPrice={(amount) => money(amount, regional)}
              gridClassName="grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
              searchPlaceholder={t('searchMenu')}
            />
          </section>

          {/* Ticket panel: always side-by-side on md+ portrait & landscape tablets */}
          <section className="hidden min-h-0 min-w-0 flex-col rounded-xl border border-border bg-card p-2.5 md:flex">
            {ticketPanelNode}
          </section>
        </main>
      )}

      {/* Portrait tablet tables drawer */}
      <Drawer open={tablesDrawerOpen} onOpenChange={setTablesDrawerOpen}>
        <DrawerContent className="h-[85dvh] text-foreground">
          <div className="flex h-full min-h-0 flex-col px-3 pb-3 pt-2">{tablesPanelNode}</div>
        </DrawerContent>
      </Drawer>

      {/* Phone cart drawer */}
      <Drawer open={mobileCartOpen} onOpenChange={setMobileCartOpen}>
        <DrawerTrigger asChild>
          <button
            className="fixed bottom-5 end-5 z-40 flex h-14 items-center gap-2 rounded-full bg-brand px-4 text-white shadow-lg hover:bg-brand-hover active:bg-brand-hover md:hidden"
            aria-label={t('currentTicket')}
          >
            <ShoppingCart size={20} />
            {draftItemCount > 0 && (
              <span className="text-sm font-bold tabular-nums">
                <Ltr>{money(draftTotal, regional)}</Ltr>
              </span>
            )}
            {draftItemCount > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1 text-xs font-bold text-white">
                <Ltr>{draftItemCount}</Ltr>
              </span>
            )}
          </button>
        </DrawerTrigger>
        <DrawerContent className="h-[88dvh] text-foreground">
          <div className="flex h-full min-h-0 flex-col px-3 pb-3 pt-2">{ticketPanelNode}</div>
        </DrawerContent>
      </Drawer>

      {/* Full floorplan modal for spacious tapping on lg+ when plan mode is chosen? Inline already works nicely; keep toggle simple. */}

      {addonModalProduct && (
        <AddonModal
          product={addonModalProduct}
          currency={regional?.currency || ''}
          country={regional?.country}
          initialQuantity={addonModalQuantity}
          initialVariant={addonModalVariant}
          onAdd={(addedProduct, qty, addons, instructions, variant) => {
            if (sendInFlightRef.current || addonModalSendSeqRef.current !== sendSeqRef.current) {
              return;
            }
            addDraftLine(addedProduct, qty, addons, instructions, variant);
          }}
          onClose={() => {
            setAddonModalProduct(null);
            setAddonModalQuantity(1);
            setAddonModalVariant(null);
          }}
        />
      )}

      {editingDraftLine && (
        <AddonModal
          product={editingDraftLine.product}
          currency={regional?.currency || ''}
          country={regional?.country}
          mode="edit"
          initialQuantity={editingDraftLine.quantity}
          initialAddons={editingDraftLine.addons}
          initialInstructions={editingDraftLine.special_instructions}
          initialVariant={editingDraftLine.variant}
          onAdd={(_editedProduct, qty, addons, instructions, variant) => {
            if (sendInFlightRef.current || editingDraftSendSeqRef.current !== sendSeqRef.current) {
              return;
            }
            updateDraftLine(editingDraftLine.id, qty, addons, instructions, variant);
          }}
          onClose={() => setEditingDraftLine(null)}
        />
      )}

      {moveTableModalOpen && activeTable && currentOrder && canMoveTable && (
        <MoveTableModal
          sourceTable={
            { ...activeTable, activeOrder: currentOrder } as unknown as FullTable
          }
          apiClient={api || undefined}
          formatPrice={(amount) => money(amount, regional)}
          onClose={() => setMoveTableModalOpen(false)}
          onSuccess={async (movedData) => {
            const sourceTableId = String(
              (movedData.sourceTable as ServerTable | undefined)?.id ?? activeTable.id,
            );
            const targetTable = movedData.targetTable as ServerTable;
            const targetTableId = String(targetTable.id);
            const targetTableName = targetTable.name || targetTable.number;
            const prevAttempt = sendAttemptsByTableRef.current[sourceTableId];
            if (prevAttempt) {
              const nextSnapshot: SendSnapshot = {
                ...prevAttempt.snapshot,
                tableId: targetTableId,
                requestTableId: prevAttempt.snapshot.requestTableId ?? prevAttempt.snapshot.tableId,
                tableName: targetTableName ?? prevAttempt.snapshot.tableName,
              };
              sendAttemptsByTableRef.current[targetTableId] = {
                signature: sendAttemptSignature(
                  targetTableId,
                  nextSnapshot.draftLines,
                  nextSnapshot.customerName,
                  nextSnapshot.customerPhone,
                  nextSnapshot.orderNotes,
                  nextSnapshot.guestCount,
                ),
                nonce: prevAttempt.nonce,
                snapshot: nextSnapshot,
              };
              delete sendAttemptsByTableRef.current[sourceTableId];
            }
            setMoveTableModalOpen(false);
            if (selectedTableIdRef.current === sourceTableId) {
              selectTable(targetTableId);
            }
            await loadTablesAndHeld().catch(() => {});
          }}
        />
      )}

      {billPreviewOpen && currentOrder && (
        <ServerBillPreviewModal
          order={currentOrder}
          tableName={activeTable?.name || activeTable?.number || null}
          formatPrice={(amount) => money(amount, regional)}
          canPrintBill={billPrintingEnabled}
          printing={busyActionId === 'print-bill'}
          onPrintBill={handlePrintBillOnDemand}
          onClose={() => setBillPreviewOpen(false)}
        />
      )}

      {managerPinAction && (
        <ServerManagerPinModal
          title={
            managerPinAction.kind === 'void_item'
              ? t('voidItemTitle')
              : t('cancelOrderTitle', { number: managerPinAction.orderNumber })
          }
          description={
            managerPinAction.kind === 'void_item'
              ? t('voidItemDesc', { name: managerPinAction.label })
              : t('cancelOrderDesc')
          }
          confirmLabel={
            managerPinAction.kind === 'void_item' ? t('voidItem') : t('cancelOrder')
          }
          busy={managerPinBusy}
          error={managerPinError}
          onConfirm={handleManagerPinConfirm}
          onClose={() => {
            setManagerPinAction(null);
            setManagerPinError('');
          }}
        />
      )}

      {confirmCancelItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xs rounded-2xl border border-border bg-card p-5 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-base font-bold text-foreground">{t('cancelItemTitle')}</h2>
              <button
                type="button"
                onClick={() => setConfirmCancelItem(null)}
                aria-label={tCommon('close')}
                className="text-muted-foreground hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              {t('cancelItemDesc', { name: confirmCancelItem.product_name })}
            </p>
            <div className="mt-4 flex gap-2">
              <Button
                variant="outline"
                onClick={() => setConfirmCancelItem(null)}
                className="flex-1"
              >
                {tCommon('cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={handleCancelPendingItemConfirmed}
                className="flex-1"
              >
                {t('cancelItem')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {confirmCancelOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xs rounded-2xl border border-border bg-card p-5 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-base font-bold text-foreground">
                {t('cancelOrderTitle', { number: confirmCancelOrder.order_number })}
              </h2>
              <button
                type="button"
                onClick={() => setConfirmCancelOrder(null)}
                aria-label={tCommon('close')}
                className="text-muted-foreground hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">{t('cancelOrderDesc')}</p>
            <div className="mt-4 flex gap-2">
              <Button
                variant="outline"
                onClick={() => setConfirmCancelOrder(null)}
                className="flex-1"
              >
                {tCommon('cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={handleCancelOrderConfirmed}
                className="flex-1"
              >
                {t('cancelOrder')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {splitModalState && (
        <SplitCheckModal
          bill={splitModalState.bill}
          order={splitModalState.order}
          apiClient={api || undefined}
          formatPrice={(amount) => money(amount, regional)}
          onClose={() => setSplitModalState(null)}
          onSplit={async (bills, departingBill) => {
            setSplitModalState(null);
            toast.success(t('splitCheckSuccess'));
            await loadTablesAndHeld().catch(() => {});
            if (currentOrder) await loadOrder(selectedTableId).catch(() => {});
            if (canTakePayment && departingBill) {
              setPaymentModalBills([departingBill]);
            } else if (canTakePayment && bills.length > 0) {
              setPaymentModalBills(bills);
            }
          }}
        />
      )}

      {paymentModalBills && api && (
        <ServerPaymentModal
          api={api}
          bills={paymentModalBills}
          formatPrice={(amount) => money(amount, regional)}
          onClose={() => setPaymentModalBills(null)}
          onPaid={async (_updatedBill, allSettled) => {
            if (allSettled) {
              setPaymentModalBills(null);
              setCurrentOrder(null);
            } else if (currentOrder) {
              const refreshed = await ensureOrderBills(currentOrder.id);
              if (refreshed) setPaymentModalBills(refreshed.all);
            }
            await loadTablesAndHeld().catch(() => {});
            if (!allSettled && selectedTableId && selectedTableId !== TAKEAWAY_KEY) {
              await loadOrder(selectedTableId).catch(() => {});
            }
          }}
        />
      )}

      {api && (
        <AccountCredentialsDialog
          open={credentialsOpen}
          onOpenChange={setCredentialsOpen}
          apiClient={api}
          endpoints={{
            me: '/api/auth/me',
            passwordChange: '/api/auth/password/change',
            pinChange: '/api/auth/pin/change',
          }}
          initialHasPin={user.has_pin}
          userId={user.id}
          getSessionToken={() => localStorage.getItem(TOKEN_KEY)}
          onSessionUpdated={({ token: freshToken, hasPin }) => {
            if (!localStorage.getItem(TOKEN_KEY)) return;
            localStorage.setItem(TOKEN_KEY, freshToken);
            setUser((prev) =>
              prev ? { ...prev, ...(hasPin !== undefined ? { has_pin: hasPin } : {}) } : prev,
            );
          }}
        />
      )}
    </div>
  );
}
