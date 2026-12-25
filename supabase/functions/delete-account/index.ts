import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

Deno.serve(async (request) => {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const authorization = request.headers.get("Authorization");
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!authorization || !url || !serviceKey || !anonKey) {
    return Response.json({ error: "Authentication or server configuration missing" }, { status: 401 });
  }

  const caller = createClient(url, anonKey, { global: { headers: { Authorization: authorization } } });
  const { data: { user }, error } = await caller.auth.getUser();
  if (error || !user) return Response.json({ error: "Invalid session" }, { status: 401 });

  const admin = createClient(url, serviceKey);
  const { data: owned, error: ownedError } = await admin
    .from("pregnancies")
    .select("id")
    .eq("owner_user_id", user.id);
  if (ownedError) return Response.json({ error: "Could not check owned pregnancies" }, { status: 500 });
  for (const pregnancy of owned ?? []) {
    const files: string[] = [];
    const collectFiles = async (path: string): Promise<void> => {
      let offset = 0;
      while (true) {
        const { data: entries, error: listError } = await admin.storage
          .from("checkup-attachments")
          .list(path, { limit: 1000, offset });
        if (listError) throw listError;
        const current = entries ?? [];
        for (const entry of current) {
          const entryPath = `${path}/${entry.name}`;
          if (entry.metadata) files.push(entryPath);
          else await collectFiles(entryPath);
        }
        if (current.length < 1000) break;
        offset += current.length;
      }
    };
    try {
      await collectFiles(pregnancy.id);
      for (let index = 0; index < files.length; index += 100) {
        const { error: removeError } = await admin.storage
          .from("checkup-attachments")
          .remove(files.slice(index, index + 100));
        if (removeError) throw removeError;
      }
    } catch {
      return Response.json({ error: "Could not delete pregnancy attachments" }, { status: 500 });
    }
    const { error: removeError } = await admin.from("pregnancies").delete().eq("id", pregnancy.id);
    if (removeError) return Response.json({ error: "Could not delete pregnancy data" }, { status: 500 });
  }
  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) return Response.json({ error: "Could not delete account" }, { status: 500 });
  return Response.json({ ok: true });
});
