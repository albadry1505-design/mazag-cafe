import { I18nProvider } from '@/lib/i18n';
import { PortalProvider } from '@/components/PortalContext';
import { PortalShell } from '@/components/PortalShell';

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return (
    <I18nProvider>
      <PortalProvider>
        <PortalShell>{children}</PortalShell>
      </PortalProvider>
    </I18nProvider>
  );
}
