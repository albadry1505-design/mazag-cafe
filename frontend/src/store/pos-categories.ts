import { create } from 'zustand';
import type { Category } from '@/lib/types';
import type { PosCategorySort } from '@/lib/pos-sort';

export type PosSidebarView = 'categories' | 'menu';

interface PosCategoriesState {
  categories: Category[];
  selectedCategory: string | null;
  categorySort: PosCategorySort;
  sidebarView: PosSidebarView;
  setCategories: (categories: Category[]) => void;
  setSelectedCategory: (id: string | null) => void;
  setCategorySort: (sort: PosCategorySort) => void;
  setSidebarView: (view: PosSidebarView) => void;
  reset: () => void;
}

export const usePosCategoriesStore = create<PosCategoriesState>((set) => ({
  categories: [],
  selectedCategory: null,
  categorySort: 'saved',
  sidebarView: 'categories',
  setCategories: (categories) => set({ categories }),
  setSelectedCategory: (selectedCategory) => set({ selectedCategory }),
  setCategorySort: (categorySort) => set({ categorySort }),
  setSidebarView: (sidebarView) => set({ sidebarView }),
  reset: () =>
    set({
      categories: [],
      selectedCategory: null,
      categorySort: 'saved',
      sidebarView: 'categories',
    }),
}));
