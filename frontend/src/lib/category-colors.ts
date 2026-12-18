export interface CategoryColorClasses {
  bg: string;
  text: string;
  border: string;
  activeBg: string;
  activeText: string;
}

export interface SidebarCategoryColorClasses {
  bg: string;
  text: string;
  border: string;
  activeBg: string;
  activeText: string;
  activeBorder: string;
}

export const CATEGORY_COLORS: Record<string, CategoryColorClasses> = {
  red: {
    bg: 'bg-red-50 dark:bg-red-950/40',
    text: 'text-red-700 dark:text-red-300',
    border: 'border-red-200 dark:border-red-800/40',
    activeBg: 'bg-red-500',
    activeText: 'text-white',
  },
  orange: {
    bg: 'bg-orange-50 dark:bg-orange-950/40',
    text: 'text-orange-700 dark:text-orange-300',
    border: 'border-orange-200 dark:border-orange-800/40',
    activeBg: 'bg-orange-500',
    activeText: 'text-white',
  },
  amber: {
    bg: 'bg-amber-50 dark:bg-amber-950/40',
    text: 'text-amber-700 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-800/40',
    activeBg: 'bg-amber-500',
    activeText: 'text-white',
  },
  yellow: {
    bg: 'bg-yellow-50 dark:bg-yellow-950/40',
    text: 'text-yellow-700 dark:text-yellow-300',
    border: 'border-yellow-200 dark:border-yellow-800/40',
    activeBg: 'bg-yellow-500',
    activeText: 'text-white',
  },
  lime: {
    bg: 'bg-lime-50 dark:bg-lime-950/40',
    text: 'text-lime-700 dark:text-lime-300',
    border: 'border-lime-200 dark:border-lime-800/40',
    activeBg: 'bg-lime-500',
    activeText: 'text-white',
  },
  green: {
    bg: 'bg-green-50 dark:bg-green-950/40',
    text: 'text-green-700 dark:text-green-300',
    border: 'border-green-200 dark:border-green-800/40',
    activeBg: 'bg-green-500',
    activeText: 'text-white',
  },
  emerald: {
    bg: 'bg-emerald-50 dark:bg-emerald-950/40',
    text: 'text-emerald-700 dark:text-emerald-300',
    border: 'border-emerald-200 dark:border-emerald-800/40',
    activeBg: 'bg-emerald-500',
    activeText: 'text-white',
  },
  teal: {
    bg: 'bg-teal-50 dark:bg-teal-950/40',
    text: 'text-teal-700 dark:text-teal-300',
    border: 'border-teal-200 dark:border-teal-800/40',
    activeBg: 'bg-teal-500',
    activeText: 'text-white',
  },
  cyan: {
    bg: 'bg-cyan-50 dark:bg-cyan-950/40',
    text: 'text-cyan-700 dark:text-cyan-300',
    border: 'border-cyan-200 dark:border-cyan-800/40',
    activeBg: 'bg-cyan-500',
    activeText: 'text-white',
  },
  sky: {
    bg: 'bg-sky-50 dark:bg-sky-950/40',
    text: 'text-sky-700 dark:text-sky-300',
    border: 'border-sky-200 dark:border-sky-800/40',
    activeBg: 'bg-sky-500',
    activeText: 'text-white',
  },
  blue: {
    bg: 'bg-blue-50 dark:bg-blue-950/40',
    text: 'text-blue-700 dark:text-blue-300',
    border: 'border-blue-200 dark:border-blue-800/40',
    activeBg: 'bg-blue-500',
    activeText: 'text-white',
  },
  indigo: {
    bg: 'bg-indigo-50 dark:bg-indigo-950/40',
    text: 'text-indigo-700 dark:text-indigo-300',
    border: 'border-indigo-200 dark:border-indigo-800/40',
    activeBg: 'bg-indigo-500',
    activeText: 'text-white',
  },
  violet: {
    bg: 'bg-violet-50 dark:bg-violet-950/40',
    text: 'text-violet-700 dark:text-violet-300',
    border: 'border-violet-200 dark:border-violet-800/40',
    activeBg: 'bg-violet-500',
    activeText: 'text-white',
  },
  purple: {
    bg: 'bg-purple-50 dark:bg-purple-950/40',
    text: 'text-purple-700 dark:text-purple-300',
    border: 'border-purple-200 dark:border-purple-800/40',
    activeBg: 'bg-purple-500',
    activeText: 'text-white',
  },
  fuchsia: {
    bg: 'bg-fuchsia-50 dark:bg-fuchsia-950/40',
    text: 'text-fuchsia-700 dark:text-fuchsia-300',
    border: 'border-fuchsia-200 dark:border-fuchsia-800/40',
    activeBg: 'bg-fuchsia-500',
    activeText: 'text-white',
  },
  pink: {
    bg: 'bg-pink-50 dark:bg-pink-950/40',
    text: 'text-pink-700 dark:text-pink-300',
    border: 'border-pink-200 dark:border-pink-800/40',
    activeBg: 'bg-pink-500',
    activeText: 'text-white',
  },
  rose: {
    bg: 'bg-rose-50 dark:bg-rose-950/40',
    text: 'text-rose-700 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-800/40',
    activeBg: 'bg-rose-500',
    activeText: 'text-white',
  },
};

export function getCategoryColorClasses(
  color: string | null | undefined,
): CategoryColorClasses | null {
  if (!color) return null;
  return CATEGORY_COLORS[color.toLowerCase()] || null;
}

export const SIDEBAR_CATEGORY_COLORS: Record<string, SidebarCategoryColorClasses> = {
  red: {
    bg: 'bg-red-50 hover:bg-red-100 dark:bg-red-950/75 dark:hover:bg-red-900/80',
    text: 'text-red-900 dark:text-white/95',
    border: 'border-red-200 dark:border-red-800/50',
    activeBg: 'bg-red-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-red-500',
  },
  orange: {
    bg: 'bg-orange-50 hover:bg-orange-100 dark:bg-orange-950/75 dark:hover:bg-orange-900/80',
    text: 'text-orange-900 dark:text-white/95',
    border: 'border-orange-200 dark:border-orange-800/50',
    activeBg: 'bg-orange-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-orange-500',
  },
  amber: {
    bg: 'bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/75 dark:hover:bg-amber-900/80',
    text: 'text-amber-900 dark:text-white/95',
    border: 'border-amber-200 dark:border-amber-800/50',
    activeBg: 'bg-amber-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-amber-500',
  },
  yellow: {
    bg: 'bg-yellow-50 hover:bg-yellow-100 dark:bg-yellow-950/75 dark:hover:bg-yellow-900/80',
    text: 'text-yellow-900 dark:text-white/95',
    border: 'border-yellow-200 dark:border-yellow-800/50',
    activeBg: 'bg-yellow-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-yellow-500',
  },
  lime: {
    bg: 'bg-lime-50 hover:bg-lime-100 dark:bg-lime-950/75 dark:hover:bg-lime-900/80',
    text: 'text-lime-900 dark:text-white/95',
    border: 'border-lime-200 dark:border-lime-800/50',
    activeBg: 'bg-lime-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-lime-500',
  },
  green: {
    bg: 'bg-green-50 hover:bg-green-100 dark:bg-green-950/75 dark:hover:bg-green-900/80',
    text: 'text-green-900 dark:text-white/95',
    border: 'border-green-200 dark:border-green-800/50',
    activeBg: 'bg-green-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-green-500',
  },
  emerald: {
    bg: 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/75 dark:hover:bg-emerald-900/80',
    text: 'text-emerald-900 dark:text-white/95',
    border: 'border-emerald-200 dark:border-emerald-800/50',
    activeBg: 'bg-emerald-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-emerald-500',
  },
  teal: {
    bg: 'bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/75 dark:hover:bg-teal-900/80',
    text: 'text-teal-900 dark:text-white/95',
    border: 'border-teal-200 dark:border-teal-800/50',
    activeBg: 'bg-teal-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-teal-500',
  },
  cyan: {
    bg: 'bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/75 dark:hover:bg-cyan-900/80',
    text: 'text-cyan-900 dark:text-white/95',
    border: 'border-cyan-200 dark:border-cyan-800/50',
    activeBg: 'bg-cyan-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-cyan-500',
  },
  sky: {
    bg: 'bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/75 dark:hover:bg-sky-900/80',
    text: 'text-sky-900 dark:text-white/95',
    border: 'border-sky-200 dark:border-sky-800/50',
    activeBg: 'bg-sky-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-sky-500',
  },
  blue: {
    bg: 'bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/75 dark:hover:bg-blue-900/80',
    text: 'text-blue-900 dark:text-white/95',
    border: 'border-blue-200 dark:border-blue-800/50',
    activeBg: 'bg-blue-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-blue-500',
  },
  indigo: {
    bg: 'bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/75 dark:hover:bg-indigo-900/80',
    text: 'text-indigo-900 dark:text-white/95',
    border: 'border-indigo-200 dark:border-indigo-800/50',
    activeBg: 'bg-indigo-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-indigo-500',
  },
  violet: {
    bg: 'bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/75 dark:hover:bg-violet-900/80',
    text: 'text-violet-900 dark:text-white/95',
    border: 'border-violet-200 dark:border-violet-800/50',
    activeBg: 'bg-violet-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-violet-500',
  },
  purple: {
    bg: 'bg-purple-50 hover:bg-purple-100 dark:bg-purple-950/75 dark:hover:bg-purple-900/80',
    text: 'text-purple-900 dark:text-white/95',
    border: 'border-purple-200 dark:border-purple-800/50',
    activeBg: 'bg-purple-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-purple-500',
  },
  fuchsia: {
    bg: 'bg-fuchsia-50 hover:bg-fuchsia-100 dark:bg-fuchsia-950/75 dark:hover:bg-fuchsia-900/80',
    text: 'text-fuchsia-900 dark:text-white/95',
    border: 'border-fuchsia-200 dark:border-fuchsia-800/50',
    activeBg: 'bg-fuchsia-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-fuchsia-500',
  },
  pink: {
    bg: 'bg-pink-50 hover:bg-pink-100 dark:bg-pink-950/75 dark:hover:bg-pink-900/80',
    text: 'text-pink-900 dark:text-white/95',
    border: 'border-pink-200 dark:border-pink-800/50',
    activeBg: 'bg-pink-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-pink-500',
  },
  rose: {
    bg: 'bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/75 dark:hover:bg-rose-900/80',
    text: 'text-rose-900 dark:text-white/95',
    border: 'border-rose-200 dark:border-rose-800/50',
    activeBg: 'bg-rose-600 shadow-sm ring-1 ring-white/25',
    activeText: 'text-white',
    activeBorder: 'border-rose-500',
  },
};

export const SIDEBAR_CATEGORY_FALLBACK: SidebarCategoryColorClasses = {
  bg: 'bg-card hover:bg-muted dark:bg-zinc-800/80 dark:hover:bg-zinc-700/80',
  text: 'text-foreground dark:text-zinc-100',
  border: 'border-border dark:border-zinc-700/60',
  activeBg: 'bg-brand dark:bg-amber-600 shadow-sm',
  activeText: 'text-white',
  activeBorder: 'border-brand dark:border-amber-500',
};

export function getSidebarCategoryColorClasses(
  color: string | null | undefined,
): SidebarCategoryColorClasses {
  if (!color) return SIDEBAR_CATEGORY_FALLBACK;
  return SIDEBAR_CATEGORY_COLORS[color.toLowerCase()] || SIDEBAR_CATEGORY_FALLBACK;
}
