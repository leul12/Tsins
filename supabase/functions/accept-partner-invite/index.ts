import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405, headers: corsHeaders });
  const authorization = request.headers.get("Authorization");
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!authorization || !url || !serviceKey || !anonKey) {
    return Response.json({ error: "Authentication or server configuration missing" }, { status: 401, headers: corsHeaders });
  }
  const caller = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error: authError } = await caller.auth.getUser();
  if (authError || !user?.email) return Response.json({ error: "Invalid session" }, { status: 401, headers: corsHeaders });

  const admin = createClient(url, serviceKey);
  const normalizedEmail = user.email.toLowerCase();
  const { data: invites, error: inviteError } = await admin
    .from("pregnancy_invites")
    .select("pregnancy_id")
    .eq("email", normalizedEmail);
  if (inviteError) return Response.json({ error: "Could not load invitations" }, { status: 500, headers: corsHeaders });
  for (const invite of invites ?? []) {
    const { error } = await admin.from("members").upsert({
      pregnancy_id: invite.pregnancy_id,
      user_id: user.id,
      role: "partner",
    });
    if (error) return Response.json({ error: "Could not join the shared pregnancy" }, { status: 500, headers: corsHeaders });
  }
  const { error: deleteError } = await admin
    .from("pregnancy_invites")
    .delete()
    .eq("email", normalizedEmail);
  if (deleteError) return Response.json({ error: "Could not clear accepted invitations" }, { status: 500, headers: corsHeaders });
  return Response.json({ ok: true }, { headers: corsHeaders });
});
