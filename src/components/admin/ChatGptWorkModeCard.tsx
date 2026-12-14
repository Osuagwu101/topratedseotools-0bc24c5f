import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { adminGetChatGptWorkMode, adminSetChatGptWorkMode } from "@/lib/chatgpt-controls.functions";

const queryKey = ["admin-chatgpt-work-mode"] as const;

export function ChatGptWorkModeCard() {
  const queryClient = useQueryClient();
  const setting = useQuery({ queryKey, queryFn: () => adminGetChatGptWorkMode() });
  const update = useMutation({
    mutationFn: (enabled: boolean) => adminSetChatGptWorkMode({ data: { enabled } }),
    onSuccess: (value) => queryClient.setQueryData(queryKey, value),
    onError: () => toast.error("Could not save the Work Mode setting."),
  });

  return (
    <section className="flex items-center justify-between gap-4 rounded-lg border bg-card p-4">
      <div>
        <label htmlFor="chatgpt-work-mode" className="font-medium">ChatGPT Work Mode</label>
        <p className="text-sm text-muted-foreground">Controls Work Mode for all OneClick writers. Regular ChatGPT stays available.</p>
        {setting.isError && <p role="alert" className="text-sm text-destructive">Could not load the Work Mode setting.</p>}
      </div>
      <Switch id="chatgpt-work-mode" checked={setting.data?.enabled ?? false}
        disabled={!setting.data || update.isPending} onCheckedChange={(enabled) => update.mutate(enabled)} />
    </section>
  );
}
