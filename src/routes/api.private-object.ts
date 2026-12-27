import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/private-object")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const { servePrivateObject } = await import("@/lib/private-r2-storage.server");
        return servePrivateObject(request);
      },
      PUT: async ({ request }) => {
        const { servePrivateObject } = await import("@/lib/private-r2-storage.server");
        return servePrivateObject(request);
      },
    },
  },
});
