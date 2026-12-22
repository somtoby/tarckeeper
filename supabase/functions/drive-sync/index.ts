// tarcKeeper drive-sync: link a clinic's Google Drive folder (shared with tarcKeeper's service account)
// and list new form photos into public.files. Photos stay in the clinic's Drive; only file ids, names
// and links are stored. Needs the secret GOOGLE_SA_JSON (service account key, pasted by the platform owner).
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPA_URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const SA = (() => { try { const j = JSON.parse(Deno.env.get("GOOGLE_SA_JSON") || ""); return j.client_email && j.private_key ? j : null; } catch { return null; } })();
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const b64u = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64s = (s: string) => b64u(new TextEncoder().encode(s));
const FOLDER = "application/vnd.google-apps.folder";

let tok = "", tokExp = 0;
async function gtoken(): Promise<string> {
  if (tok && Date.now() < tokExp - 60_000) return tok;
  const now = Math.floor(Date.now() / 1000);
  const h = b64s(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const c = b64s(JSON.stringify({ iss: SA.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = String(SA.private_key).replace(/-----[^-]+-----/g, "").replace(/\s/g, "");
  const der = Uint8Array.from(atob(pem), (x) => x.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(h + "." + c));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${h}.${c}.${b64u(sig)}` }) });
  const j = await r.json();
  if (!j.access_token) throw new Error("google_auth");
  tok = j.access_token; tokExp = Date.now() + (j.expires_in || 3600) * 1000;
  return tok;
}
async function gget(path: string, params: Record<string, string> = {}) {
  const u = new URL("https://www.googleapis.com/drive/v3/" + path);
  Object.entries({ supportsAllDrives: "true", ...params }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { headers: { Authorization: "Bearer " + (await gtoken()) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const parseId = (s: string) => {
  s = (s || "").trim();
  const m = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) || s.match(/^([A-Za-z0-9_-]{10,})$/);
  return m ? m[1] : null;
};
async function folderInfo(id: string) {
  const r = await gget("files/" + id, { fields: "id,name,mimeType,trashed" });
  if (r.status === 404 || r.status === 403) return { error: "not_shared" };
  if (r.status !== 200) return { error: "drive_error" };
  if (r.body.mimeType !== FOLDER) return { error: "not_folder" };
  if (r.body.trashed) return { error: "trashed" };
  return { id: r.body.id, name: r.body.name };
}
async function listFiles(id: string) {
  const out: any[] = []; let page = "";
  do {
    const r = await gget("files", { q: `'${id}' in parents and trashed=false and (mimeType contains 'image/' or mimeType='application/pdf')`, fields: "nextPageToken,files(id,name,mimeType,createdTime,webViewLink)", pageSize: "200", orderBy: "createdTime", includeItemsFromAllDrives: "true", ...(page ? { pageToken: page } : {}) });
    if (r.status !== 200) throw new Error(r.status === 404 || r.status === 403 ? "not_shared" : "drive_error");
    out.push(...(r.body.files || [])); page = r.body.nextPageToken || "";
  } while (page && out.length < 5000);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") || "";
    const user = createClient(SUPA_URL, ANON, { global: { headers: { Authorization: auth } } });
    const { data: u } = await user.auth.getUser();
    if (!u?.user) return J({ error: "signed_out" }, 401);
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "info");
    if (action === "info") return J({ ready: !!SA, address: SA?.client_email || null });
    const org = String(body.org_id || "");
    const admin = createClient(SUPA_URL, SRK);
    const { data: m } = await admin.from("org_members").select("role").eq("org_id", org).eq("user_id", u.user.id).eq("active", true).maybeSingle();
    let role = m?.role as string | undefined;
    if (!role) { const { data: pa } = await user.rpc("am_platform_admin"); if (pa) role = "owner"; }
    if (!role) return J({ error: "not_member" }, 403);
    const { data: o } = await admin.from("orgs").select("settings").eq("id", org).single();
    const settings = (o?.settings || {}) as Record<string, any>;
    const drive = settings.drive || null;
    const save = async (d: unknown) => { await admin.from("orgs").update({ settings: { ...settings, drive: d } }).eq("id", org); };

    if (action === "status") return J({ ready: !!SA, address: SA?.client_email || null, drive, can_link: role === "owner" });
    if (!SA) return J({ error: "not_ready" });

    if (action === "link") {
      if (role !== "owner") return J({ error: "owner_only" }, 403);
      const id = parseId(String(body.folder || ""));
      if (!id) return J({ error: "bad_link" });
      const f = await folderInfo(id);
      if ("error" in f) return J(f);
      const d = { folder_id: f.id, folder_name: f.name, linked_at: new Date().toISOString(), linked_by: u.user.email, last_check: null, last_found: 0 };
      await save(d);
      return J({ ok: true, drive: d });
    }
    if (action === "unlink") {
      if (role !== "owner") return J({ error: "owner_only" }, 403);
      await save(null); return J({ ok: true });
    }
    if (action === "check") {
      if (!["owner", "admin", "clinician", "staff"].includes(role)) return J({ error: "not_allowed" }, 403);
      if (!drive?.folder_id) return J({ error: "not_linked" });
      if (!body.force && drive.last_check && Date.now() - Date.parse(drive.last_check) < 120_000) return J({ ok: true, added: 0, skipped: true, drive });
      let files;
      try { files = await listFiles(drive.folder_id); }
      catch (e) { const d = { ...drive, last_check: new Date().toISOString(), last_error: String((e as Error).message) }; await save(d); return J({ error: d.last_error, drive: d }); }
      const { data: have } = await admin.from("files").select("external_id").eq("org_id", org).eq("store", "gdrive");
      const known = new Set((have || []).map((x: any) => x.external_id));
      const rows = files.filter((f) => !known.has(f.id)).map((f) => ({ org_id: org, kind: "form_photo", store: "gdrive", external_id: f.id, name: f.name, status: "new", uploaded_by: null, meta: { mime: f.mimeType, link: f.webViewLink, created: f.createdTime, via: "drive_folder" } }));
      let newIds: string[] = [];
      if (rows.length) { const { data: ins, error } = await admin.from("files").upsert(rows, { onConflict: "org_id,store,external_id", ignoreDuplicates: true }).select("id,meta"); if (error) return J({ error: "save_failed" }); newIds = (ins || []).sort((a: any, b: any) => String(a.meta?.created).localeCompare(String(b.meta?.created))).map((x: any) => x.id); }
      const d = { ...drive, last_check: new Date().toISOString(), last_found: files.length, last_error: null };
      await save(d);
      return J({ ok: true, added: newIds.length, new_ids: newIds, total: files.length, drive: d });
    }
    return J({ error: "unknown_action" }, 400);
  } catch (e) {
    return J({ error: (e as Error).message === "google_auth" ? "google_auth" : "server_error" }, 500);
  }
});
