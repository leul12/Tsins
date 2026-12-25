import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return Response.json({ error: "Method not allowed" }, { status: 405, headers: corsHeaders });
  }

  const authorization = request.headers.get("Authorization");
  if (!authorization) {
    return Response.json({ error: "Authentication required" }, { status: 401, headers: corsHeaders });
  }

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!url || !serviceKey || !anonKey) {
    return Response.json({ error: "Server is not configured" }, { status: 500, headers: corsHeaders });
  }

  const admin = createClient(url, serviceKey);
  const callerClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authorization } },
  });
  const { data: { user }, error: authError } = await callerClient.auth.getUser();
  if (authError || !user) {
    return Response.json({ error: "Invalid session" }, { status: 401, headers: corsHeaders });
  }

  let payload: { email?: unknown; pregnancy_id?: unknown } | null;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: "Request body must be valid JSON" }, { status: 400, headers: corsHeaders });
  }
  const email = typeof payload?.email === "string" ? payload.email.trim().toLowerCase() : "";
  const pregnancyId = typeof payload?.pregnancy_id === "string" ? payload.pregnancy_id : "";
  if (!email || !pregnancyId || email === user.email?.toLowerCase()) {
    return Response.json({ error: "A different partner email and pregnancy are required" }, { status: 400, headers: corsHeaders });
  }

  const { data: membership, error: memberError } = await admin
    .from("members")
    .select("role")
    .eq("pregnancy_id", pregnancyId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (memberError || membership?.role !== "owner") {
    return Response.json({ error: "Only the pregnancy owner can invite a partner" }, { status: 403, headers: corsHeaders });
  }

  const { data: existingUser, error: existingUserError } = await admin
    .from("users")
    .select("id")
    .eq("email", email)
    .maybeSingle();
  if (existingUserError) {
    return Response.json({ error: "Could not check the invited account" }, { status: 500, headers: corsHeaders });
  }
  if (existingUser) {
    const { error: memberInsertError } = await admin
      .from("members")
      .upsert({ pregnancy_id: pregnancyId, user_id: existingUser.id, role: "partner" });
    if (memberInsertError) {
      return Response.json({ error: "Could not add the existing account" }, { status: 500, headers: corsHeaders });
    }
    return Response.json({ ok: true, existingAccount: true }, { headers: corsHeaders });
  }

  const { error: inviteRowError } = await admin
    .from("pregnancy_invites")
    .upsert({ pregnancy_id: pregnancyId, email, invited_by: user.id }, { onConflict: "pregnancy_id,email" });
  if (inviteRowError) {
    return Response.json({ error: "Could not save invitation" }, { status: 500, headers: corsHeaders });
  }
  const scheme = Deno.env.get("APP_SCHEME") ?? "tsinsagar";
  const { error: emailError } = await admin.auth.admin.inviteUserByEmail(email, {
    redirectTo: `${scheme}://invite?pregnancy=${encodeURIComponent(pregnancyId)}`,
  });
  if (emailError) {
    await admin.from("pregnancy_invites").delete().eq("pregnancy_id", pregnancyId).eq("email", email);
    return Response.json({ error: emailError.message }, { status: 400, headers: corsHeaders });
  }
  return Response.json({ ok: true }, { headers: corsHeaders });
});
