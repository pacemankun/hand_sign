import { useCallback, useEffect, useState } from 'react';
import { CreateWizardPage } from './pages/CreateWizardPage';
import { ManageEnvelopePage } from './pages/ManageEnvelopePage';
import { SignEnvelopePage } from './pages/SignEnvelopePage';

export function App() {
  const [pathname, setPathname] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = useCallback((to: string) => {
    if (window.location.pathname !== to) {
      window.history.pushState(null, '', to);
      setPathname(to);
      window.scrollTo({ top: 0 });
    }
  }, []);

  const manageMatch = pathname.match(/^\/manage\/([^/]+)\/?$/);
  if (manageMatch) {
    return (
      <ManageEnvelopePage
        adminToken={decodeURIComponent(manageMatch[1])}
        navigate={navigate}
      />
    );
  }

  const signMatch = pathname.match(/^\/sign\/([^/]+)\/?$/);
  if (signMatch) {
    return <SignEnvelopePage signToken={decodeURIComponent(signMatch[1])} />;
  }

  return <CreateWizardPage navigate={navigate} />;
}
