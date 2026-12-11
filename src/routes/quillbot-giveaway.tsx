import { createFileRoute } from "@tanstack/react-router";
import { SiteLayout } from "@/components/site/SiteLayout";

export const Route = createFileRoute("/quillbot-giveaway")({
  head: () => ({
    meta: [
      { title: "Season of Love QuillBot Giveaway | Top Rated SEO Tools" },
      { name: "description", content: "Claim 72 hours of QuillBot Premium access. The first 10 eligible claims get a private workspace." },
    ],
  }),
  component: () => <SiteLayout><div /></SiteLayout>,
});
