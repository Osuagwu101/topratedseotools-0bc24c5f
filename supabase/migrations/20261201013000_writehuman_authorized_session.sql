-- Allow Admin to store an encrypted WriteHuman session.
-- The supported-tools check only listed five tools, so every WriteHuman save failed.
ALTER TABLE public.tool_authorized_sessions
  DROP CONSTRAINT IF EXISTS tool_authorized_sessions_supported_tools;

ALTER TABLE public.tool_authorized_sessions
  ADD CONSTRAINT tool_authorized_sessions_supported_tools
  CHECK (tool_slug = ANY (ARRAY['stealthwriter'::text, 'phrasly'::text, 'chatgpt'::text, 'grammarly'::text, 'claude'::text, 'writehuman'::text]));
