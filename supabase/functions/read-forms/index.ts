// tarcKeeper read-forms: read photos of paper exam forms with Claude and file them as draft records
// (new patient, or a new visit for an existing one) in To check. Writes run as the signed-in user, so RLS
// and the audit log apply. Needs secret ANTHROPIC_API_KEY; Drive files also need GOOGLE_SA_JSON.
import { createClient } from "jsr:@supabase/supabase-js@2";
import Anthropic from "npm:@anthropic-ai/sdk";

const SUPA_URL = Deno.env.get("SUPABASE_URL")!, ANON = Deno.env.get("SUPABASE_ANON_KEY")!, SRK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AKEY = Deno.env.get("ANTHROPIC_API_KEY") || "";
const SA = (() => { try { const j = JSON.parse(Deno.env.get("GOOGLE_SA_JSON") || ""); return j.client_email && j.private_key ? j : null; } catch { return null; } })();
const MODEL = "claude-opus-5-6";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const J = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const b64 = (u8: Uint8Array) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const b64u = (buf: ArrayBuffer | Uint8Array) => b64(new Uint8Array(buf)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let gtok = "", gexp = 0;
async function gtoken() {
  if (gtok && Date.now() < gexp - 60_000) return gtok;
  const now = Math.floor(Date.now() / 1000), enc = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const h = enc({ alg: "RS256", typ: "JWT" }), c = enc({ iss: SA.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 });
  const der = Uint8Array.from(atob(String(SA.private_key).replace(/-----[^-]+-----/g, "").replace(/\s/g, "")), (x) => x.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(h + "." + c));
  const r = await (await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${h}.${c}.${b64u(sig)}` }) })).json();
  if (!r.access_token) throw new Error("google_auth");
  gtok = r.access_token; gexp = Date.now() + (r.expires_in || 3600) * 1000; return gtok;
}

const VA = ["va_unaided", "va_aided", "va_near", "va_aidednear", "va_ph"];
const EX = ["ex_lids", "ex_conj", "ex_cornea", "ex_ac", "ex_pupil", "ex_iris", "ex_lens", "ex_vitreous", "ex_fundus", "ex_cdr", "iop"];
const SX = ["sx_itching", "sx_photophobia", "sx_pain", "sx_headache", "sx_tearing", "sx_flashes"];
const S = { type: "string" } as const;
const obj = (p: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(p), properties: p });
const eyeRow = (keys: string[], extra: Record<string, unknown> = {}) => ({ type: "array", items: obj({ key: { type: "string", enum: keys }, od: S, os: S, ...extra }) });
const SCHEMA = obj({
  patients: { type: "array", items: obj({
    pages: { type: "array", items: { type: "integer" } },
    pairing_reason: S,
    surname: S, first_name: S, other_names: S, sex: { type: "string", enum: ["F", "M", ""] }, age_years: S, dob: S, phone: S, address: S,
    visit_date: S, chief_complaint: S,
    symptoms: { type: "array", items: { type: "string", enum: SX } },
    history: obj({ lee: S, lme: S, pohx: S, pmhx: S, fohx: S, fmhx: S, allergies: S, medications: S }),
    acuity: eyeRow(VA),
    exam: eyeRow(EX, { eye_unclear: { type: "boolean" } }),
    assessment: S, plan: S, follow_up: S,
    rx: obj({ present: { type: "boolean" }, od_sph: S, od_cyl: S, od_axis: S, od_add: S, os_sph: S, os_cyl: S, os_axis: S, os_add: S, pd: S, lens_type: { type: "string", enum: ["Distance", "Near", "Bifocal", "Multifocal", ""] }, notes: S }),
    billing: obj({ items: { type: "array", items: obj({ label: S, amount: S }) }, total: S, paid: S, balance: S, sums_check: { type: "string", enum: ["ok", "mismatch", "incomplete"] } }),
    unsure: { type: "array", items: obj({ field: S, note: S }) },
    transcript: S,
  }) },
  unreadable_pages: { type: "array", items: { type: "integer" } },
});

const SYSTEM = `You read photos of handwritten eye examination forms from a Nigerian optometry clinic and turn them into draft records that staff will check against the photo.

The pages are numbered from 0 in the order staff added them. A patient's printed exam sheet is often followed by a plain sheet with no name, holding the subjective refraction, diagnosis, lenses, drops and the bill. Group pages into patients. A nameless sheet belongs with the named sheet it was photographed next to, unless clear evidence says otherwise, such as pen impressions pressed through from another sheet, matching dates, or ages and complaints that fit. Say in pairing_reason what you based each grouping on.

Rules:
- Copy what is written. Never invent, complete or correct clinical values. Leave a field as "" when nothing is written.
- Fill fields by what the writing is, not by the printed label: a phone number written on the Address line goes in phone, and an age written in the DOB box goes in age_years with dob left "".
- Dates as YYYY-MM-DD when the full date is written (forms use day/month/year), otherwise as written.
- Names: surname is the family name. When the order is unclear, keep the order written (first word as first_name) and add an unsure note.
- Phone: digits only as written, keeping a leading 0.
- Visual acuity as written, e.g. 6/6-3, 6/12-, N14. Use the row the value sits on; if it sits between two rows, pick the likelier one and add an unsure note.
- Exam findings often run across rows and across both eye columns. When a finding does not clearly belong to one eye, put it in od and os both and set eye_unclear true. Ignore struck-out words.
- Prescriptions: OD is the right eye, OS the left. sph, cyl and add as signed numbers like +2.00 or -1.00; axis 1 to 180 without the degree sign. "Add" applies to both eyes unless written per eye. A fused or flat-top "BF" lens is Bifocal. Put coatings and extras (AR = anti-reflective, photo = photochromic) in rx.notes.
- Shorthand: Subj = subjective refraction, Dx = diagnosis, Rx = what was prescribed or sold, Gutt = eye drops, T with a bar = t.i.d. (three times a day), x 30/7 = for 30 days, NAD = nothing abnormal detected, PERRLA = pupils equal, round, reactive to light and accommodation, LEE = last eye exam, LME = last medical exam, POHx/PMHx/FOHx/FMHx = past ocular / past medical / family ocular / family medical history, C/C = chief complaint, Cons = consultation fee. Keep these terms as the clinic writes them in the record, but expand drug-dosing shorthand in plan.
- Put the diagnosis in assessment, and plans, drops with their dosing, and tests to do in plan.
- Billing amounts in naira as plain numbers without commas. Check that the items add up to the total and that total minus paid equals balance; set sums_check accordingly ("incomplete" when no total or payment is written).
- Add an unsure entry, with the record's field name, for every word or number you are not sure of, and for every grouping you are not sure of. Field names: surname, first_name, phone, age_years, visit_date, chief_complaint, lee, lme, pohx, pmhx, fohx, fmhx, allergies, medications, the acuity and exam keys with _od or _os, assessment, plan, rx, billing.
- transcript: every word on the pages for that patient, line by line, as written, for staff to compare.
- List any page you cannot read at all in unreadable_pages.`;

async function fileBytes(admin: any, f: any): Promise<{ data: string; mime: string } | { error: string }> {
  let buf: Uint8Array, mime = f.meta?.mime || "image/jpeg";
  if (f.store === "supabase") {
    const { data, error } = await admin.storage.from("forms").download(f.external_id);
    if (error || !data) return { error: "missing" };
    buf = new Uint8Array(await data.arrayBuffer()); mime = data.type || mime;
  } else if (f.store === "gdrive") {
    if (!SA) return { error: "drive_not_ready" };
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${f.external_id}?alt=media&supportsAllDrives=true`, { headers: { Authorization: "Bearer " + (await gtoken()) } });
    if (!r.ok) return { error: "drive_" + r.status };
    buf = new Uint8Array(await r.arrayBuffer()); mime = r.headers.get("content-type") || mime;
  } else return { error: "store" };
  if (buf.length > 4_800_000) return { error: "too_large" };
  return { data: b64(buf), mime: mime.split(";")[0] };
}

const num = (s: string) => { const t = (s || "").replace(/[^\d.+-]/g, ""); if (!t) return null; const n = Number(t); return isFinite(n) ? n : null; };
const q4 = (n: number | null) => (n == null || Math.abs(n * 4 - Math.round(n * 4)) > 1e-6 ? null : n);
const digits = (s: string) => (s || "").replace(/\D/g, "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const auth = req.headers.get("Authorization") || "";
    const user = createClient(SUPA_URL, ANON, { global: { headers: { Authorization: auth } } });
    const { data: u } = await user.auth.getUser();
    if (!u?.user) return J({ error: "signed_out" }, 401);
    const body = await req.json().catch(() => ({}));
    if (body.action === "info") return J({ ready: !!AKEY, drive_ready: !!SA });
    if (!AKEY) return J({ error: "not_ready" });
    const org = String(body.org_id || "");
    const ids: string[] = (body.file_ids || []).map(String).slice(0, 12);
    const admin = createClient(SUPA_URL, SRK);
    const { data: m } = await admin.from("org_members").select("role").eq("org_id", org).eq("user_id", u.user.id).eq("active", true).maybeSingle();
    let role = m?.role; if (!role) { const { data: pa } = await user.rpc("am_platform_admin"); if (pa) role = "owner"; }
    if (!role || !["owner", "admin", "clinician", "staff"].includes(role)) return J({ error: "not_allowed" }, 403);
    if (!ids.length) return J({ error: "no_files" });

    const { data: files } = await admin.from("files").select("*").eq("org_id", org).in("id", ids);
    const F = ids.map((id) => (files || []).find((f: any) => f.id === id)).filter(Boolean) as any[];
    const content: any[] = []; const pageFile: any[] = []; const failed: any[] = [];
    for (const f of F) {
      const b = await fileBytes(admin, f);
      if ("error" in b) { failed.push({ id: f.id, name: f.name, error: b.error }); continue; }
      content.push({ type: "text", text: `Page ${pageFile.length} (${f.name || "photo"}):` });
      content.push(b.mime === "application/pdf" ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b.data } } : { type: "image", source: { type: "base64", media_type: b.mime, data: b.data } });
      pageFile.push(f);
    }
    if (!pageFile.length) { for (const x of failed) await admin.from("files").update({ status: "failed", meta: { ...(F.find((f) => f.id === x.id)?.meta || {}), error: x.error } }).eq("id", x.id); return J({ error: "no_readable_files", failed }); }
    content.push({ type: "text", text: "Read these pages and return the records." });

    const client = new Anthropic({ apiKey: AKEY });
    const resp: any = await client.beta.messages.create({
      model: MODEL, max_tokens: 32000, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      output_config: { effort: "high", format: { type: "json_schema", schema: SCHEMA } },
      system: SYSTEM, messages: [{ role: "user", content }],
    } as any);
    if (resp.stop_reason !== "end_turn") return J({ error: "reader_" + resp.stop_reason });
    const txt = [...resp.content].reverse().find((c: any) => c.type === "text")?.text || "";
    let out: any; try { out = JSON.parse(txt); } catch { return J({ error: "reader_bad_json" }); }

    const results: any[] = [];
    for (const p of out.patients || []) {
      const pf = (p.pages || []).map((i: number) => pageFile[i]).filter(Boolean);
      // Look the person up by phone, then by name, in this clinic only.
      let pid: string | null = null, matched: any = null;
      const ph = digits(p.phone);
      if (ph.length >= 7) {
        const { data: c } = await user.from("patients").select("id,patient_no,surname,first_name,phone").eq("org_id", org).neq("status", "archived").ilike("phone", `%${ph.slice(-10)}%`).limit(5);
        matched = (c || [])[0] || null;
      }
      if (!matched && p.surname && p.first_name) {
        for (const [a, b] of [[p.surname, p.first_name], [p.first_name, p.surname]]) {
          const { data: c } = await user.from("patients").select("id,patient_no,surname,first_name,phone").eq("org_id", org).neq("status", "archived").ilike("surname", a.trim()).ilike("first_name", b.trim()).limit(5);
          if ((c || [])[0]) { matched = c![0]; break; }
        }
      }
      const flags = (p.unsure || []).map((x: any) => ({ field: x.field, note: x.note }));
      if (matched) pid = matched.id;
      else {
        const sex = ["F", "M"].includes(p.sex) ? p.sex : null;
        const dob = /^\d{4}-\d{2}-\d{2}$/.test(p.dob) && p.dob <= new Date().toISOString().slice(0, 10) ? p.dob : null;
        const { data: np, error } = await user.from("patients").insert({ org_id: org, status: "draft", surname: p.surname || "(no surname)", first_name: p.first_name || "(no first name)", other_names: p.other_names || null, sex, dob, phone: p.phone || null, address: p.address || null, source: "paper_photo", extra: p.age_years ? { age_years: p.age_years, age_on: p.visit_date || null } : {} }).select("id,patient_no").single();
        if (error) { results.push({ error: "patient_" + error.message, name: `${p.first_name} ${p.surname}` }); continue; }
        pid = np.id; matched = null;
      }
      const vd = /^\d{4}-\d{2}-\d{2}$/.test(p.visit_date) ? p.visit_date : null;
      const pick = (rows: any[], keys: string[]) => { const o: Record<string, string> = {}; for (const r of rows || []) if (keys.includes(r.key)) { if (r.od) o[r.key + "_od"] = r.od; if (r.os) o[r.key + "_os"] = r.os; if (r.eye_unclear) flags.push({ field: r.key + "_od", note: "Written across both eye columns; check which eye." }); } return o; };
      const hist = Object.fromEntries(Object.entries(p.history || {}).filter(([, v]) => v));
      if (p.billing?.sums_check === "mismatch") flags.push({ field: "billing", note: "The bill doesn't add up as written." });
      if (!vd) flags.push({ field: "visit_date", note: p.visit_date ? `Date written as "${p.visit_date}".` : "No date on the form." });
      if (p.age_years && !p.dob) flags.push({ field: "dob", note: `Age ${p.age_years} written; no date of birth.` });
      const { data: v, error: ve } = await user.from("visits").insert({
        org_id: org, patient_id: pid, status: "draft", source: "paper_photo", visit_date: vd || new Date().toISOString().slice(0, 10),
        chief_complaint: p.chief_complaint || null, symptoms: Object.fromEntries((p.symptoms || []).map((k: string) => [k, "Yes"])), history: hist,
        acuity: pick(p.acuity, VA), exam: pick(p.exam, EX), assessment: p.assessment || null, plan: p.plan || null, follow_up: p.follow_up || null,
        raw_notes: p.transcript || null, photo_id: pf[0]?.id || null, flags, billing: p.billing || {},
      }).select("id,visit_no").single();
      if (ve) { results.push({ error: "visit_" + ve.message }); continue; }
      let rx_no = null;
      if (p.rx?.present) {
        const r = p.rx, x: Record<string, unknown> = { org_id: org, patient_id: pid, visit_id: v.id, rx_date: vd || new Date().toISOString().slice(0, 10), lens_type: r.lens_type || null, notes: r.notes || null };
        for (const e of ["od", "os"]) {
          x[e + "_sph"] = /^pl/i.test(r[e + "_sph"] || "") ? 0 : q4(num(r[e + "_sph"])); x[e + "_cyl"] = q4(num(r[e + "_cyl"]));
          const ax = parseInt(r[e + "_axis"], 10); x[e + "_axis"] = ax >= 1 && ax <= 180 ? ax : null;
          const ad = q4(num(r[e + "_add"])); x[e + "_add"] = ad != null && ad >= 0 && ad <= 4 ? ad : null;
        }
        const pd = num(r.pd); x.pd = pd != null && pd >= 40 && pd <= 80 ? pd : null;
        const { data: rr, error: re } = await user.from("prescriptions").insert(x).select("rx_no").single();
        if (re) flags.push({ field: "rx", note: "Prescription could not be saved: " + re.message }); else rx_no = rr.rx_no;
      }
      for (const f of pf) await user.from("files").update({ status: "read", patient_id: pid, meta: { ...(f.meta || {}), visit_id: v.id } }).eq("id", f.id);
      results.push({ visit_no: v.visit_no, rx_no, new_patient: !matched, matched_patient: matched?.patient_no || null, pages: pf.map((f: any) => f.name), unsure: flags.length });
    }
    for (const i of out.unreadable_pages || []) if (pageFile[i]) await user.from("files").update({ status: "failed" }).eq("id", pageFile[i].id);
    for (const x of failed) await admin.from("files").update({ status: "failed" }).eq("id", x.id);
    return J({ ok: true, results, failed, unreadable: (out.unreadable_pages || []).map((i: number) => pageFile[i]?.name), usage: resp.usage, model: resp.model });
  } catch (e) {
    const msg = (e as Error).message || "";
    return J({ error: /google_auth/.test(msg) ? "google_auth" : "server_error", detail: msg.slice(0, 300) }, 500);
  }
});
