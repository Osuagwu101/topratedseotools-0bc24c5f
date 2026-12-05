import { CustomerDiagnosticBanner } from "@/components/auth/CustomerDiagnosticBanner";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import { Toaster } from "sonner";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
import { APP_NAME, APP_DESCRIPTION } from "@/lib/site-config";
import {
  BRAND_APPLE_TOUCH_ICON_PATH,
  BRAND_FAVICON_ICO_PATH,
  BRAND_FAVICON_PNG_PATH,
  BRAND_LOGO_URL,
  BRAND_MANIFEST_PATH,
} from "@/lib/brand-assets";
import { getActiveTheme } from "@/lib/site-settings.functions";
import { MarketingTags } from "@/components/marketing/MarketingTags";
import { MarketingProvider } from "@/components/marketing/MarketingProvider";
import { ConsentBanner } from "@/components/marketing/ConsentBanner";
import { CurrencyProvider } from "@/components/currency/CurrencyProvider";
import { EmailConfirmationFeedback } from "@/components/auth/EmailConfirmationFeedback";

function NotFoundComponent() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <div className="text-gradient-primary text-7xl font-bold">404</div>
        <h2 className="mt-4 text-xl font-semibold">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-gradient-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-glow hover:opacity-90"
          >
            Go home
          </Link>
          <Link
            to="/tools"
            className="inline-flex items-center justify-center rounded-md border border-input px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Browse tools
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold tracking-tight">This page didn't load</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Something went wrong on our end. Try refreshing or head back home.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => {
              router.invalidate();
              reset();
            }}
            className="inline-flex items-center justify-center rounded-md bg-gradient-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-glow hover:opacity-90"
          >
            Try again
          </button>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium hover:bg-muted"
          >
            Go home
          </a>
        </div>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  loader: async () => {
    try {
      return await getActiveTheme();
    } catch {
      return { activeTheme: "theme-1" as const };
    }
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, interactive-widget=resizes-content" },
      { title: `${APP_NAME} | Individual SEO and AI Tool Subscriptions` },
      { name: "description", content: APP_DESCRIPTION },
      { name: "author", content: APP_NAME },
      { name: "theme-color", content: "#1e4e8c" },
      { property: "og:site_name", content: APP_NAME },
      { property: "og:title", content: `${APP_NAME} | Individual SEO and AI Tool Subscriptions` },
      { property: "og:description", content: APP_DESCRIPTION },
      { property: "og:type", content: "website" },
      { property: "og:image", content: BRAND_LOGO_URL },
      { name: "twitter:card", content: "summary" },
      { name: "twitter:title", content: `${APP_NAME} | Individual SEO and AI Tool Subscriptions` },
      { name: "twitter:description", content: APP_DESCRIPTION },
      { name: "twitter:image", content: BRAND_LOGO_URL },
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "Organization",
          name: APP_NAME,
          url: "https://topratedseotools.com",
          logo: "https://topratedseotools.com/api/public/brand-logo",
          description: APP_DESCRIPTION,
        }),
      },
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: APP_NAME,
          url: "https://topratedseotools.com",
        }),
      },
    ],
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", href: BRAND_FAVICON_PNG_PATH, type: "image/png", sizes: "any" },
      { rel: "shortcut icon", href: BRAND_FAVICON_ICO_PATH },
      { rel: "icon", href: BRAND_FAVICON_ICO_PATH, sizes: "any" },
      { rel: "apple-touch-icon", sizes: "180x180", href: BRAND_APPLE_TOUCH_ICON_PATH },
      { rel: "manifest", href: BRAND_MANIFEST_PATH },
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap",
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  const data = Route.useLoaderData();
  const themeClass = data?.activeTheme ?? "theme-1";
  return (
    <html lang="en" className={themeClass}>
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <CurrencyProvider>
        <EmailConfirmationFeedback />
        <MarketingProvider />
        <MarketingTags />
        <CustomerDiagnosticBanner />
        <Outlet />
        <ConsentBanner />
        <Toaster position="top-right" richColors closeButton />
      </CurrencyProvider>
    </QueryClientProvider>
  );
}
