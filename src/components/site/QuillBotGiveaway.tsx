import { Link, useRouterState } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Gift } from "lucide-react";
import { useEffect, useState } from "react";
import {
  claimQuillBotGiveaway,
  getMyQuillBotGiveaway,
  getQuillBotGiveaway,
} from "@/lib/quillbot-giveaway.functions";
import { startQuillBotProxyLaunch } from "@/lib/quillbot-app-launch.functions";

const publicKey = ["quillbot-giveaway"];
const path = "/quillbot-giveaway" as const;
const button = "inline-flex min-h-10 items-center justify-center rounded-lg bg-[#161b2c] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#2a334d] disabled:opacity-60";

function countdown(end: number, now: number) {
  const seconds = Math.max(0, Math.ceil((end - now) / 1000));
  return [
    Math.floor(seconds / 3600),
    Math.floor((seconds % 3600) / 60),
    seconds % 60,
  ].map((part) => String(part).padStart(2, "0")).join(":");
}

export function QuillBotGiveaway() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const isLanding = pathname === path;
  const Heading = isLanding ? "h1" : "h2";
  const showTrial = isLanding || pathname === "/dashboard";
  const qc = useQueryClient();
  const [userId, setUserId] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const status = useQuery({
    queryKey: publicKey,
    queryFn: () => getQuillBotGiveaway(),
    refetchInterval: (query) => query.state.data?.open || !query.state.data?.endsAt ? 5000 : false,
    staleTime: 1000,
  });
  const ownKey = ["quillbot-giveaway-claim", userId];
  const own = useQuery({
    queryKey: ownKey,
    queryFn: () => getMyQuillBotGiveaway(),
    enabled: !!userId && (showTrial || !!status.data?.open),
  });

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void import("@/integrations/supabase/client").then(({ supabase }) => {
      if (cancelled) return;
      const { data } = supabase.auth.onAuthStateChange((_event, session) => {
        if (!cancelled) setUserId(session?.user.id ?? null);
      });
      unsubscribe = () => data.subscription.unsubscribe();
    });
    return () => { cancelled = true; unsubscribe?.(); };
  }, []);

  const expiresAt = own.data?.expiresAt ? Date.parse(own.data.expiresAt) : NaN;
  const active = expiresAt > now;
  const open = !!status.data?.open && (status.data.endsAt ?? 0) > now;
  const ticking = active || open;
  useEffect(() => {
    if (!ticking) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ticking]);

  const claim = useMutation({
    mutationFn: () => claimQuillBotGiveaway(),
    onSuccess: async (data) => {
      if (data.expiresAt) qc.setQueryData(ownKey, { claimed: true, expiresAt: data.expiresAt });
      await Promise.all([
        qc.invalidateQueries({ queryKey: publicKey }),
        qc.invalidateQueries({ queryKey: ownKey }),
        qc.invalidateQueries({ queryKey: ["my-granted-access"] }),
      ]);
    },
  });
  const launch = useMutation({
    mutationFn: () => startQuillBotProxyLaunch(),
    onSuccess: ({ launch_url }) => window.location.assign(launch_url),
  });

  const result = claim.data?.result;
  const notice =
    result === "already_has_access" ? "You already have active QuillBot access." :
    result === "ineligible" ? "Your account needs to be active to claim this offer." :
    result === "unavailable" ? "QuillBot is temporarily unavailable. Please try again shortly." :
    result === "closed" ? "The giveaway has closed." :
    claim.isError ? "We couldn’t confirm your claim. Please try again." : null;

  if (showTrial && active) {
    return (
      <section aria-label="Your QuillBot giveaway access" className="border-b border-[#dec9a4] bg-[#faf2e6] text-[#191d29]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div>
            <h2 className="font-bold">Your free QuillBot Premium access is active</h2>
            <p className="mt-1 text-sm">Time left <strong className="ml-1 tabular-nums">{countdown(expiresAt, now)}</strong></p>
            <p className="text-xs text-[#5d514b]">Expires {new Date(expiresAt).toLocaleString()}</p>
            {launch.isError && <p role="alert" className="mt-1 text-sm">Couldn’t open QuillBot. Please try again or contact support.</p>}
          </div>
          <button type="button" className={button} disabled={launch.isPending} onClick={() => launch.mutate()}>
            {launch.isPending ? "Opening QuillBot…" : "Open QuillBot"}
          </button>
        </div>
      </section>
    );
  }

  if (!isLanding && (!open || own.data?.claimed)) return null;
  if (isLanding && status.isPending) {
    return <p role="status" className="mx-auto max-w-6xl px-4 py-12">Checking giveaway availability…</p>;
  }

  return (
    <section aria-label="Season of Love QuillBot giveaway"
      className={isLanding ? "bg-[#faf2e6] py-12 text-[#191d29] sm:py-20" : "border-b border-[#dec9a4] bg-[#faf2e6] text-[#191d29]"}>
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
        <div className="max-w-xl">
          <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[#795526]">
            <Gift size={15} aria-hidden="true" /> Season of Love
          </p>
          <Heading className={isLanding ? "mt-3 text-4xl font-black leading-tight sm:text-5xl" : "mt-1 text-lg font-bold"}>
            3 free days of QuillBot Premium
          </Heading>
          <p className="mt-1 text-sm text-[#4c4037]">
            The first 10 to claim get instant access. Your work stays private from other users in the shared workspace.
          </p>
          {open && status.data?.endsAt != null && (
            <p className="mt-2 text-xs font-semibold tabular-nums">
              {status.data.remaining} {status.data.remaining === 1 ? "spot" : "spots"} left · Claim window closes in {countdown(status.data.endsAt, now)}
            </p>
          )}
          {notice && <p role="status" className="mt-2 text-sm">{notice}</p>}
        </div>
        {open && !own.data?.claimed ? (
          userId ? (
            <button type="button" className={button} disabled={claim.isPending || own.isPending || result === "already_has_access" || result === "closed"} onClick={() => claim.mutate()}>
              {claim.isPending ? "Claiming…" : "Claim free access"}
            </button>
          ) : isLanding ? (
            <div className="flex flex-wrap items-center gap-3">
              <Link className={button} to="/login" search={{ redirect: path }}>Sign in to claim</Link>
              <Link className="text-sm font-semibold underline" to="/register" search={{ redirect: path }}>Create an account</Link>
            </div>
          ) : <Link className={button} to={path}>Claim free access</Link>
        ) : <p className="font-semibold">{own.data?.claimed ? "Your giveaway access has ended." : "The giveaway is closed."}</p>}
      </div>
    </section>
  );
}
