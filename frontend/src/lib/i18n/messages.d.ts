import type ar from './messages/ar.json';
import type { Locale } from './languages';

type Messages = typeof ar;

declare module 'use-intl' {
  interface AppConfig {
    Messages: Messages;
    Locale: Locale;
  }
}
