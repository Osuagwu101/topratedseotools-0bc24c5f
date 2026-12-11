import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { SiteLayout } from "@/components/site/SiteLayout";
import { Button, buttonVariants } from "@/components/ui/button";
import { getOfferEmailPreference, updateOfferEmailPreference } from "@/lib/offer-emails.functions";

export const Route = createFileRoute("/email-offers")({
  head: () => ({ meta: [{ title: "Email Offers | Top Rated SEO Tools" }] }),
  component: EmailOffers,
});

function EmailOffers() {
  const [userId, setUserId] = useState<string | null>();
  const queryClient = useQueryClient();
  const queryKey = ["offer-email-preference", userId];
  const preference = useQuery({
    queryKey,
    queryFn: () => getOfferEmailPreference(),
    enabled: !!userId,
  });
  const update = useMutation({
    mutationFn: (action: "subscribe" | "unsubscribe") =>
      updateOfferEmailPreference({ data: action }),
    onSuccess: (next) => queryClient.setQueryData(queryKey, next),
  });

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    void import("@/integrations/supabase/client").then(({ supabase }) => {
      if (disposed) return;
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!disposed) setUserId(session?.user.id ?? null);
      });
      unsubscribe = () => data.subscription.unsubscribe();
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  return (
    <SiteLayout>
      <section className="mx-auto max-w-2xl px-4 py-16 sm:px-6 sm:py-24">
        <div className="rounded-2xl border bg-card p-6 sm:p-10">
          <Mail className="mb-4 size-7 text-primary" aria-hidden />
          <h1 className="text-3xl font-bold tracking-tight">Email offers</h1>
          <p className="mt-3 text-muted-foreground">
            Get occasional emails from Top Rated SEO Tools about giveaways, free trials,
            and special offers. You can unsubscribe here or from any offer email.
          </p>
          <div className="mt-6" aria-live="polite">
            {userId === undefined || (userId && preference.isPending) ? (
              <p>Loading email preferences…</p>
            ) : !userId ? (
              <div className="flex flex-wrap gap-3">
                <Link to="/login" search={{ redirect: "/email-offers" }} className={buttonVariants()}>
                  Sign in
                </Link>
                <Link to="/register" search={{ redirect: "/email-offers" }} className={buttonVariants({ variant: "outline" })}>
                  Create an account
                </Link>
              </div>
            ) : preference.isError && !preference.data ? (
              <Button variant="outline" onClick={() => void preference.refetch()}>Retry loading preferences</Button>
            ) : preference.data === "unverified" ? (
              <p>Verify your account email to subscribe.</p>
            ) : preference.data === "opted-out-globally" ? (
              <p>
                Your email is opted out of all Top Rated marketing emails. Contact{" "}
                <a className="underline" href="mailto:support@topratedseotools.com">support</a>{" "}
                if you want to change that preference.
              </p>
            ) : preference.data === "subscribed" ? (
              <>
                <p className="mb-3">You’re subscribed to email offers.</p>
                <Button variant="outline" disabled={update.isPending} onClick={() => update.mutate("unsubscribe")}>
                  Unsubscribe from offers
                </Button>
              </>
            ) : (
              <Button disabled={update.isPending} onClick={() => update.mutate("subscribe")}>
                Subscribe to email offers
              </Button>
            )}
            {update.isError && <p className="mt-3 text-sm text-destructive">Couldn’t save your preference. Please try again.</p>}
          </div>
          <Link to="/privacy" className="mt-6 inline-block text-sm text-muted-foreground underline">
            Privacy policy
          </Link>
        </div>
      </section>
    </SiteLayout>
  );
}
