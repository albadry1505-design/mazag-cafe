'use client';

import { memo, useCallback, useEffect, useMemo, useRef } from 'react';
import { Pin, Search, SlidersHorizontal, X } from 'lucide-react';
import toast from 'react-hot-toast';
import type { Category, Product, ProductVariant } from '@/lib/types';
import { useCartStore } from '@/store/cart';
import { usePosSettingsStore, type ProductTileSize } from '@/store/pos-settings';
import { nameToColor } from '@/lib/image-utils';
import { getCategoryColorClasses } from '@/lib/category-colors';
import TagBadge from './DietaryBadge';
import { productNeedsCustomizer } from '@/lib/product-variants';
import api from '@/lib/api';
import { useTranslations } from 'use-intl';
import { fractionalQuantityStep, parseDbTimestamp } from '@/lib/utils';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { resolveScannedProduct } from '@/lib/scale-barcode';
import { subscribeToQuickSearch } from '@/lib/quick-search';
import { parseQuantitySearch } from '@/lib/quantity-search';
import {
  sortCategories,
  sortProducts,
  type PosCategorySort,
  type PosItemSort,
} from '@/lib/pos-sort';
import CollapsiblePosChoices from './CollapsiblePosChoices';

const TILE_SIZE_STYLES: Record<
  ProductTileSize,
  {
    gridSidebarOpen: string;
    gridSidebarClosed: string;
    gridGap: string;
    card: string;
    imageBox: string;
    initials: string;
    title: string;
    price: string;
    cartBadge: string;
    customizerSize: number;
  }
> = {
  small: {
    gridSidebarOpen: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6',
    gridSidebarClosed: 'grid-cols-2 sm:grid-cols-3 md:grid-cols-5 lg:grid-cols-7',
    gridGap: 'gap-2.5',
    card: 'min-h-[116px] flex flex-col justify-between rounded-xl p-2',
    imageBox: 'h-11 rounded-lg mb-2',
    initials: 'text-sm',
    title: 'text-xs font-semibold leading-snug',
    price: 'text-xs',
    cartBadge: 'text-[11px] w-5 h-5 rounded-es-lg',
    customizerSize: 13,
  },
  medium: {
    gridSidebarOpen: 'grid-cols-5',
    gridSidebarClosed: 'grid-cols-6',
    gridGap: 'gap-2.5',
    card: 'min-h-24 flex flex-col justify-between rounded-xl p-2',
    imageBox: 'h-14 rounded-lg mb-2',
    initials: 'text-lg',
    title: 'text-xs leading-snug',
    price: 'text-sm',
    cartBadge: 'text-[11px] w-5 h-5 rounded-es-lg',
    customizerSize: 14,
  },
  large: {
    gridSidebarOpen: 'grid-cols-4',
    gridSidebarClosed: 'grid-cols-5',
    gridGap: 'gap-3',
    card: 'min-h-36 flex flex-col justify-between rounded-xl p-2.5',
    imageBox: 'aspect-square rounded-lg mb-3',
    initials: 'text-2xl',
    title: 'text-sm leading-snug',
    price: 'text-base',
    cartBadge: 'text-xs w-6 h-6 rounded-es-lg',
    customizerSize: 16,
  },
};

/** The category chip shared by both category row modes. */
function CategoryChip({
  categoryName,
  categoryColor,
  isSelected,
  onSelect,
  wrap = false,
}: {
  categoryName: string;
  categoryColor: string | null;
  isSelected: boolean;
  onSelect: () => void;
  wrap?: boolean;
}) {
  const colorClasses = getCategoryColorClasses(categoryColor);
  return (
    <button
      onClick={onSelect}
      title={categoryName}
      className={`${wrap ? `${isSelected ? 'max-w-80' : 'max-w-56'} shrink-0 line-clamp-2 break-words text-start leading-tight` : 'max-w-56 truncate whitespace-nowrap'} px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
        isSelected
          ? colorClasses
            ? `${colorClasses.activeBg} ${colorClasses.activeText}`
            : 'bg-brand text-white'
          : colorClasses
            ? `${colorClasses.bg} ${colorClasses.text} border ${colorClasses.border} hover:opacity-80`
            : 'bg-card text-foreground border border-border hover:bg-muted'
      }`}
    >
      {categoryName}
    </button>
  );
}

/**
 * The category row. The cashier POS opts into the measured collapse row; the
 * Server App keeps the horizontal-scroll layout unchanged.
 */
function CategoryRow({
  className,
  collapse,
  categories,
  selectedCategory,
  setSelectedCategory,
  allLabel,
  resetKey,
}: {
  className: string;
  collapse: boolean;
  categories: Category[];
  selectedCategory: Category['id'] | null;
  setSelectedCategory: (id: Category['id'] | null) => void;
  allLabel: string;
  resetKey: string | null;
}) {
  const allChip = (
    <button
      onClick={() => setSelectedCategory(null)}
      title={collapse ? allLabel : undefined}
      className={`${collapse ? 'min-w-0 truncate ' : ''}px-4 py-2 rounded-lg text-sm font-medium whitespace-nowrap transition-colors ${
        !selectedCategory
          ? 'bg-brand text-white'
          : 'bg-card text-foreground border border-border hover:bg-muted'
      }`}
    >
      {allLabel}
    </button>
  );

  const categoryChips = categories
    .filter((cat) => cat.id != null)
    .map((cat) => ({
      key: String(cat.id),
      render: () => (
        <CategoryChip
          categoryName={cat.name}
          categoryColor={cat.color}
          isSelected={selectedCategory != null && String(selectedCategory) === String(cat.id)}
          onSelect={() => setSelectedCategory(cat.id)}
          wrap={!collapse}
        />
      ),
    }));

  if (!collapse) {
    return (
      <div
        data-testid="pos-category-row"
        className={`flex flex-nowrap gap-2 ${className} overflow-x-auto`}
      >
        {allChip}
        {categoryChips.map((chip) => (
          <div key={chip.key} className="shrink-0">
            {chip.render()}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={className}>
      <CollapsiblePosChoices
        data-testid="pos-category-row"
        ariaLabel={allLabel}
        resetKey={resetKey}
        choices={[
          { key: 'all', node: allChip },
          ...categoryChips.map((chip) => ({
            key: chip.key,
            node: chip.render(),
          })),
        ]}
        mandatoryKeys={['all', ...(selectedCategory != null ? [String(selectedCategory)] : [])]}
      />
    </div>
  );
}

function isValidProductQuantity(product: Product, quantity: number): boolean {
  if (!Number.isFinite(quantity) || quantity <= 0) return false;
  if (Number.isInteger(quantity)) return true;
  const step = fractionalQuantityStep(product);
  return step !== null && Math.abs(quantity / step - Math.round(quantity / step)) <= 1e-8;
}

interface Props {
  categories: Category[];
  products: Product[];
  selectedCategory: string | null;
  setSelectedCategory: (id: string | null) => void;
  search: string;
  setSearch: (s: string) => void;
  currency: string;
  onProductClick: (product: Product, quantity: number) => void;
  /** Opens the product customizer directly (e.g. from the sliders icon while Rush Mode 1-tap add is active). */
  onCustomizeProduct?: (product: Product, quantity: number) => void;
  /** A scanned variant goes through the cart customizer, so required add-ons and sold-out gating still apply. */
  onScannedVariant: (product: Product, variant: ProductVariant, quantity: number) => void;
  sidebarOpen?: boolean;
  /** Overrides for hosts that keep their own cart, such as the Server App's tableside draft. */
  cartQuantities?: ReadonlyMap<Product['id'], number>;
  onScaledProduct: (product: Product, quantity: number) => void;
  formatPrice?: (amount: number) => string;
  showImages?: boolean;
  gridClassName?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  /** Cashier-POS opt-in: measured collapsed category row with a toggle. */
  collapseCategories?: boolean;
  /** Cashier-POS opt-in: hide horizontal category chips on md+ when sidebar owns categories. */
  hideCategoriesOnDesktop?: boolean;
  categorySort?: PosCategorySort;
  itemSort?: PosItemSort;
}

interface ProductCardProps {
  product: Product;
  inCartQty: number;
  disabled: boolean;
  showProductImages: boolean;
  tileStyle: (typeof TILE_SIZE_STYLES)[ProductTileSize];
  isPinned: boolean;
  onSelect: (product: Product) => void;
  onCustomize?: (product: Product) => void;
  onTogglePin: (productId: string) => void;
  formatPrice: (amount: number) => string;
  labels: {
    outOfStock: string;
    lowStock: string;
    readyMadeNoKitchen: string;
    customisable: string;
    pinProduct: string;
    unpinProduct: string;
  };
}

const ProductCard = memo(function ProductCard({
  product,
  inCartQty,
  disabled,
  showProductImages,
  tileStyle,
  isPinned,
  onSelect,
  onCustomize,
  onTogglePin,
  formatPrice,
  labels,
}: ProductCardProps) {
  const needsCustomizer = productNeedsCustomizer(product);
  return (
    <div className="group relative flex">
      <button
        data-testid="pos-product-card"
        type="button"
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          onSelect(product);
        }}
        className={`${tileStyle.card} w-full bg-card border border-border hover:border-brand/40 active:border-brand active:bg-muted/40 hover:shadow-md transition-all text-start relative cursor-pointer overflow-hidden touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50 disabled:cursor-not-allowed`}
      >
        {!!product.track_inventory && (
          <>
            {product.stock_quantity <= 0 ? (
              <span className="absolute top-2 start-2 bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300 text-[10px] font-bold px-2 py-0.5 rounded-full z-10 shadow-sm border border-red-200 dark:border-red-800/40 pointer-events-none">
                {labels.outOfStock}
              </span>
            ) : product.stock_quantity <= (product.low_stock_threshold || 0) ? (
              <span className="absolute top-2 start-2 bg-orange-100 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 text-[10px] font-bold px-2 py-0.5 rounded-full z-10 shadow-sm border border-orange-200 dark:border-orange-800/40 pointer-events-none">
                {labels.lowStock}
              </span>
            ) : null}
          </>
        )}
        {inCartQty > 0 && (
          <span
            className={`absolute top-0 end-0 bg-brand text-white ${tileStyle.cartBadge} flex items-center justify-center font-bold z-10`}
          >
            {inCartQty}
          </span>
        )}

        <div className="w-full">
          {showProductImages && (
            <div className={`w-full ${tileStyle.imageBox} relative overflow-hidden`}>
              {/* Always-visible background tile — no flash when image loads */}
              <div
                className="absolute inset-0 flex items-center justify-center"
                style={{ backgroundColor: nameToColor(product.name) }}
              >
                <span className={`${tileStyle.initials} font-bold text-white/80`}>
                  {product.name.substring(0, 2).toUpperCase()}
                </span>
              </div>

              {/* Image overlays the tile when available */}
              {product.has_image && (
                <img
                  src={`${api.defaults.baseURL}/products/${product.id}/image?t=${product.updated_at ? parseDbTimestamp(product.updated_at).getTime() : 0}`}
                  alt={product.name}
                  className="absolute inset-0 w-full h-full object-cover rounded-lg"
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                  }}
                />
              )}

              {product.tags && product.tags.length > 0 && (
                <span className="absolute bottom-1.5 end-1.5 z-10">
                  <TagBadge tag={product.tags[0]} />
                </span>
              )}
            </div>
          )}

          <h3 className={`font-medium text-foreground ${tileStyle.title} line-clamp-2`}>
            {product.name}
          </h3>
          {product.requires_kitchen === false && (
            <p className="text-[11px] text-muted-foreground leading-snug">
              {labels.readyMadeNoKitchen}
            </p>
          )}
        </div>
        <div className="flex items-center justify-between w-full mt-1">
          <p className={`text-brand font-bold ${tileStyle.price}`}>
            {formatPrice(Number(product.price))}
          </p>
          <div className="flex items-center gap-1 shrink-0">
            {!showProductImages && product.tags && product.tags.length > 0 && (
              <TagBadge tag={product.tags[0]} />
            )}
            {needsCustomizer && (
              <span
                role={onCustomize ? 'button' : undefined}
                tabIndex={onCustomize ? 0 : undefined}
                onClick={
                  onCustomize
                    ? (e) => {
                        e.stopPropagation();
                        if (!disabled) onCustomize(product);
                      }
                    : undefined
                }
                onKeyDown={
                  onCustomize
                    ? (e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!disabled) onCustomize(product);
                        }
                      }
                    : undefined
                }
                className={`touch-target -me-2 -my-2 rounded-lg text-muted-foreground ${
                  onCustomize ? 'hover:bg-muted hover:text-brand' : ''
                }`}
                title={labels.customisable}
                aria-label={labels.customisable}
              >
                <SlidersHorizontal size={tileStyle.customizerSize} />
              </span>
            )}
          </div>
        </div>
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onTogglePin(String(product.id));
        }}
        title={isPinned ? labels.unpinProduct : labels.pinProduct}
        aria-label={isPinned ? labels.unpinProduct : labels.pinProduct}
        aria-pressed={isPinned}
        className={`absolute top-1.5 ${inCartQty > 0 ? 'end-6' : 'end-1.5'} z-20 flex h-6 w-6 items-center justify-center rounded-full border transition-opacity ${
          isPinned
            ? 'border-amber-400 bg-amber-50 text-amber-600 opacity-100 dark:border-amber-700 dark:bg-amber-950/70 dark:text-amber-400'
            : 'border-border/80 bg-card/90 text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-foreground'
        }`}
      >
        <Pin size={11} className={isPinned ? 'fill-current' : ''} />
      </button>
    </div>
  );
});

export default function ProductGrid({
  categories,
  products,
  selectedCategory,
  setSelectedCategory,
  search,
  setSearch,
  onProductClick,
  onCustomizeProduct,
  onScannedVariant,
  sidebarOpen = true,
  cartQuantities: cartQuantitiesOverride,
  onScaledProduct,
  formatPrice,
  showImages,
  gridClassName,
  searchPlaceholder,
  disabled = false,
  collapseCategories = false,
  hideCategoriesOnDesktop = false,
  categorySort = 'saved',
  itemSort = 'saved',
}: Props) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const cart = useCartStore();
  const {
    showProductImages: showProductImagesSetting,
    productTileSize: productTileSizeSetting,
    rushMode,
    pinnedProductIds,
    togglePinnedProduct,
  } = usePosSettingsStore();
  const showProductImages = (showImages ?? showProductImagesSetting) && !rushMode;
  const tileStyle =
    productTileSizeSetting === 'medium' || productTileSizeSetting === 'large'
      ? TILE_SIZE_STYLES[productTileSizeSetting]
      : TILE_SIZE_STYLES.small;
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const validateSelectionQuantity = (product: Product, quantity: number) => {
    if (isValidProductQuantity(product, quantity)) return true;
    toast.error(t('orderQuantityInvalid'));
    return false;
  };
  const tenantFmt = useFormatCurrency();
  const fmt = formatPrice ?? tenantFmt;
  useEffect(() => {
    const focusSearchInput = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    return subscribeToQuickSearch(focusSearchInput);
  }, []);
  const cartStoreQuantities = useMemo(() => {
    const quantities = new Map<Product['id'], number>();
    for (const item of cart.items) {
      quantities.set(item.product.id, (quantities.get(item.product.id) || 0) + item.quantity);
    }
    return quantities;
  }, [cart.items]);
  const cartQuantities = cartQuantitiesOverride ?? cartStoreQuantities;

  const parsedSearch = useMemo(() => parseQuantitySearch(search), [search]);
  const activeQuery = parsedSearch ? parsedSearch.query : search;

  const categoryById = useMemo(
    () => new Map(categories.map((cat) => [String(cat.id), cat])),
    [categories],
  );
  const rootCategories = useMemo(
    () => categories.filter((cat) => cat.is_active !== false && !cat.parent_id),
    [categories],
  );
  const sortedCategories = useMemo(
    () => sortCategories(rootCategories, categorySort),
    [rootCategories, categorySort],
  );
  const selectedCategoryObj = selectedCategory ? categoryById.get(String(selectedCategory)) : null;
  const activeRootId = selectedCategoryObj
    ? selectedCategoryObj.parent_id && categoryById.has(String(selectedCategoryObj.parent_id))
      ? String(selectedCategoryObj.parent_id)
      : String(selectedCategoryObj.id)
    : selectedCategory;
  const activeSubcategoryId =
    selectedCategoryObj?.parent_id && categoryById.has(String(selectedCategoryObj.parent_id))
      ? String(selectedCategoryObj.id)
      : null;

  const activeSubcategories = useMemo(() => {
    if (!activeRootId) return [];
    const children = categories.filter(
      (cat) => cat.is_active !== false && String(cat.parent_id) === String(activeRootId),
    );
    return sortCategories(children, categorySort);
  }, [categories, activeRootId, categorySort]);

  const filterCategoryId = selectedCategory ? activeSubcategoryId || String(activeRootId) : null;

  const sortedProducts = useMemo(() => sortProducts(products, itemSort), [products, itemSort]);

  const pinnedIdSet = useMemo(() => new Set(pinnedProductIds), [pinnedProductIds]);
  const pinnedProducts = useMemo(() => {
    if (pinnedProductIds.length === 0) return [];
    const byId = new Map(products.map((p) => [String(p.id), p]));
    const resolved: Product[] = [];
    for (const id of pinnedProductIds) {
      const found = byId.get(id);
      if (found) resolved.push(found);
    }
    return resolved;
  }, [pinnedProductIds, products]);

  const parsedQty = parsedSearch?.quantity ?? 1;
  const handleCardSelect = useCallback(
    (product: Product) => {
      if (!isValidProductQuantity(product, parsedQty)) {
        toast.error(t('orderQuantityInvalid'));
        return;
      }
      onProductClick(product, parsedQty);
    },
    [onProductClick, parsedQty, t],
  );
  const handleCardCustomize = useMemo(
    () =>
      onCustomizeProduct
        ? (product: Product) => {
            if (!isValidProductQuantity(product, parsedQty)) {
              toast.error(t('orderQuantityInvalid'));
              return;
            }
            onCustomizeProduct(product, parsedQty);
          }
        : undefined,
    [onCustomizeProduct, parsedQty, t],
  );
  const cardLabels = useMemo(
    () => ({
      outOfStock: t('outOfStock'),
      lowStock: t('lowStock'),
      readyMadeNoKitchen: t('readyMadeNoKitchen'),
      customisable: t('customisable'),
      pinProduct: t('pinProduct'),
      unpinProduct: t('unpinProduct'),
    }),
    [t],
  );

  const filtered = useMemo(
    () =>
      sortedProducts.filter((p) => {
        const matchCat =
          filterCategoryId === null ||
          (p.category_id != null && String(p.category_id) === filterCategoryId);
        const matchSearch =
          !activeQuery || p.name.toLowerCase().includes(activeQuery.toLowerCase());
        return matchCat && matchSearch;
      }),
    [sortedProducts, filterCategoryId, activeQuery],
  );

  return (
    <div
      data-testid="pos-product-grid"
      className="flex-1 flex flex-col min-w-0 h-full overflow-hidden"
    >
      <div className="shrink-0 mb-3">
        <div className={`relative ${hideCategoriesOnDesktop ? 'mb-2 md:mb-0' : 'mb-2'}`}>
          <Search
            size={16}
            className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.nativeEvent?.isComposing ||
                (e as { isComposing?: boolean }).isComposing ||
                e.keyCode === 229
              ) {
                return;
              }
              if (e.key === 'Escape' && search) {
                e.stopPropagation?.();
                setSearch('');
                return;
              }
              if (e.key !== 'Enter' || disabled) return;
              // Typed or pasted barcode, or multiplier search (e.g. 3*latte)
              const trimmed = search.trim();
              if (!trimmed) return;
              const rawMatch = resolveScannedProduct(trimmed, products);
              const parsedQty = rawMatch ? null : parseQuantitySearch(trimmed);
              const targetCode = parsedQty ? parsedQty.query : trimmed;
              if (!targetCode) return;
              const quantityToAdd = parsedQty ? parsedQty.quantity : 1;
              const match = rawMatch ?? resolveScannedProduct(targetCode, products);
              if (match) {
                if (match.scaleBarcode) {
                  const matchedQuantity = match.quantity * quantityToAdd;
                  if (!validateSelectionQuantity(match.product, matchedQuantity)) return;
                  onScaledProduct(match.product, matchedQuantity);
                } else if (match.variant) {
                  if (!validateSelectionQuantity(match.product, quantityToAdd)) return;
                  onScannedVariant(match.product, match.variant, quantityToAdd);
                } else {
                  if (!validateSelectionQuantity(match.product, quantityToAdd)) return;
                  onProductClick(match.product, quantityToAdd);
                }
                setSearch('');
                return;
              }

              const matchedProduct =
                filtered.find((p) => p.name.toLowerCase() === targetCode.toLowerCase()) ||
                (filtered.length === 1 ? filtered[0] : null);

              if (matchedProduct) {
                if (!validateSelectionQuantity(matchedProduct, quantityToAdd)) return;
                onProductClick(matchedProduct, quantityToAdd);
                setSearch('');
              }
            }}
            placeholder={searchPlaceholder ?? `${t('searchProducts')} [/]`}
            data-testid="pos-product-search"
            className="w-full ps-9 pe-9 py-2 bg-card border border-border rounded-xl focus:border-brand outline-none transition-colors text-sm"
          />
          {search ? (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                searchInputRef.current?.focus();
              }}
              aria-label={tCommon('clear')}
              data-testid="pos-product-search-clear"
              className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
            >
              <X size={14} />
            </button>
          ) : (
            <kbd className="hidden sm:inline-flex absolute end-3 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded border border-border bg-muted text-[10px] font-mono text-muted-foreground pointer-events-none">
              /
            </kbd>
          )}
        </div>
        <div className={hideCategoriesOnDesktop ? 'md:hidden' : undefined}>
          <CategoryRow
            className="pb-1"
            collapse={collapseCategories}
            categories={sortedCategories}
            selectedCategory={activeRootId}
            setSelectedCategory={setSelectedCategory}
            allLabel={t('allCategories')}
            resetKey={
              collapseCategories
                ? cart.customer?.id == null
                  ? null
                  : String(cart.customer.id)
                : null
            }
          />
        </div>
        {activeSubcategories.length > 0 && (
          <div
            data-testid="pos-subcategory-row"
            className="mt-1.5 flex flex-nowrap gap-2 overflow-x-auto pb-1"
          >
            {activeSubcategories.map((sub) => (
              <CategoryChip
                key={sub.id}
                categoryName={sub.name}
                categoryColor={sub.color}
                isSelected={activeSubcategoryId === String(sub.id)}
                wrap
                onSelect={() =>
                  setSelectedCategory(
                    activeSubcategoryId === String(sub.id) ? activeRootId : String(sub.id),
                  )
                }
              />
            ))}
          </div>
        )}
      </div>

      {/* Pinned Quick-Access Bar for peak-hour best sellers */}
      {!activeQuery && pinnedProducts.length > 0 && (
        <div
          data-testid="pos-pinned-bar"
          className="shrink-0 mb-2 flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
            <Pin size={11} className="fill-current" />
            <span>{t('quickAccessPinned')}</span>
          </span>
          {pinnedProducts.map((product) => {
            const inCartQty = cartQuantities.get(product.id) || 0;
            return (
              <button
                key={`pinned-${product.id}`}
                type="button"
                disabled={disabled}
                onClick={() => handleCardSelect(product)}
                className="touch-target shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-amber-300/70 bg-amber-50/70 px-2.5 py-1.5 text-xs font-semibold text-foreground transition-colors hover:border-brand hover:bg-amber-100/70 active:scale-[0.98] dark:border-amber-800/60 dark:bg-amber-950/30 dark:hover:bg-amber-950/60 disabled:opacity-50"
              >
                <span className="max-w-36 truncate">{product.name}</span>
                <span className="text-[11px] font-bold text-brand tabular-nums">
                  {fmt(Number(product.price))}
                </span>
                {inCartQty > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold text-white tabular-nums">
                    {inCartQty}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* min-h-0 overrides the content-based automatic minimum size, so a long
          catalog scrolls inside the grid instead of growing past the viewport. */}
      <div
        data-testid="pos-catalog-scroll"
        className="flex-1 min-h-0 overflow-y-auto pb-20 md:pb-0"
      >
        <div
          className={`grid ${tileStyle.gridGap} ${gridClassName ?? (sidebarOpen ? tileStyle.gridSidebarOpen : tileStyle.gridSidebarClosed)}`}
        >
          {filtered.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              inCartQty={cartQuantities.get(product.id) || 0}
              disabled={disabled}
              showProductImages={showProductImages}
              tileStyle={tileStyle}
              isPinned={pinnedIdSet.has(String(product.id))}
              onSelect={handleCardSelect}
              onCustomize={handleCardCustomize}
              onTogglePin={togglePinnedProduct}
              formatPrice={fmt}
              labels={cardLabels}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
