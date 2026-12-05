-- Support credentials are ordinary customer credentials, isolated from Admin.
-- Only the server can create/read/end diagnostic sessions.
CREATE TABLE public.customer_diagnostic_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id uuid NOT NULL REFERENCES auth.users(id),
  customer_id uuid NOT NULL REFERENCES auth.users(id),
  auth_session_id uuid NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  CHECK (admin_id <> customer_id)
);
ALTER TABLE public.customer_diagnostic_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_diagnostic_sessions FROM anon, authenticated;
GRANT ALL ON public.customer_diagnostic_sessions TO service_role;
CREATE INDEX customer_diagnostic_sessions_customer_idx ON public.customer_diagnostic_sessions(customer_id);
ALTER TABLE public.chatgpt_proxy_sessions ADD COLUMN diagnostic_session_id uuid REFERENCES public.customer_diagnostic_sessions(id);
CREATE INDEX chatgpt_proxy_sessions_diagnostic_idx ON public.chatgpt_proxy_sessions(diagnostic_session_id) WHERE diagnostic_session_id IS NOT NULL;
