import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SECRET_KEYS = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || SECRET_KEYS.default;
if (!SERVICE_KEY) throw new Error("Supabase service key is unavailable");
const APP_ORIGIN = "https://mohammedtareqabugosh-maker.github.io";
const APP_URL = APP_ORIGIN + "/sakina-prayer-jordan/";
const API = SUPABASE_URL + "/rest/v1";
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

const CORS = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-cron-secret",
  "Vary": "Origin"
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function getKeys() {
  const { data, error } = await admin.from("prayer_push_vapid_keys").select("id,public_key,private_key,cron_secret").eq("id", 1).maybeSingle();
  if (error) throw error;
  if (data) return data;
  const generated = webpush.generateVAPIDKeys();
  const candidate = { id: 1, public_key: generated.publicKey, private_key: generated.privateKey, cron_secret: randomToken() };
  const { error: insertError } = await admin.from("prayer_push_vapid_keys").upsert(candidate, { onConflict: "id", ignoreDuplicates: true });
  if (insertError) throw insertError;
  const { data: saved, error: readError } = await admin.from("prayer_push_vapid_keys").select("id,public_key,private_key,cron_secret").eq("id", 1).single();
  if (readError) throw readError;
  return saved;
}

function safeEndpoint(value: unknown) {
  if (typeof value !== "string" || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return null;
    return url.toString();
  } catch { return null; }
}

function jordanParts(now: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Amman", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(now);
  const values: Record<string, string> = {};
  for (const item of parts) values[item.type] = item.value;
  return {
    date: values.year + "-" + values.month + "-" + values.day,
    minute: Number(values.hour) * 60 + Number(values.minute),
    day: Number(values.day), month: Number(values.month), year: Number(values.year)
  };
}

function timeMinute(value: string) {
  const clean = (value || "").split(" ")[0];
  const match = /^(\d{1,2}):(\d{2})$/.exec(clean);
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
}

async function deliver(subscription: Record<string, unknown>, config: Record<string, string>, title: string, body: string, tag: string) {
  webpush.setVapidDetails(APP_ORIGIN, config.public_key, config.private_key);
  const payload = JSON.stringify({ title, body, tag, url: APP_URL });
  return await webpush.sendNotification(subscription, payload, { TTL: 300, urgency: "high", topic: tag.slice(0, 32) });
}

async function runSchedule(config: Record<string, string>) {
  const { data: subscriptions, error } = await admin.from("prayer_push_subscriptions").select("endpoint,subscription,adhan,later");
  if (error) throw error;
  if (!subscriptions?.length) return { sent: 0, activeSubscriptions: 0 };

  const local = jordanParts(new Date());
  const datePath = local.day + "-" + local.month + "-" + local.year;
  const response = await fetch("https://api.aladhan.com/v1/timingsByCity/" + datePath + "?city=Amman&country=Jordan&method=23", { cache: "no-store" });
  if (!response.ok) throw new Error("Prayer-time provider returned " + response.status);
  const payload = await response.json();
  const timings = payload?.data?.timings;
  if (!timings) throw new Error("Prayer times are missing");

  const prayers = [
    ["Fajr", "الفجر"], ["Dhuhr", "الظهر"], ["Asr", "العصر"], ["Maghrib", "المغرب"], ["Isha", "العشاء"]
  ] as const;
  const sent: string[] = [];

  for (const sub of subscriptions) {
    for (const [key, name] of prayers) {
      const prayerMinute = timeMinute(timings[key]);
      if (prayerMinute < 0) continue;
      const events: Array<{ kind: string; enabled: boolean; at: number; body: string }> = [
        { kind: "adhan", enabled: sub.adhan === true, at: prayerMinute, body: "حان الآن وقت صلاة " + name },
        { kind: "later", enabled: sub.later === true, at: prayerMinute + 15, body: "تذكير لطيف: صلاة " + name + " بانتظارك" }
      ];
      for (const event of events) {
        if (!event.enabled || event.at !== local.minute) continue;
        const eventId = local.date + "-" + key + "-" + event.kind;
        const { data: existing, error: lookupError } = await admin.from("prayer_push_deliveries").select("event_id").eq("endpoint", sub.endpoint).eq("event_id", eventId).maybeSingle();
        if (lookupError) throw lookupError;
        if (existing) continue;
        try {
          await deliver(sub.subscription, config, "سَكينة · تذكير الصلاة", event.body, eventId);
          const { error: saveError } = await admin.from("prayer_push_deliveries").insert({ endpoint: sub.endpoint, event_id: eventId });
          if (saveError && saveError.code !== "23505") throw saveError;
          sent.push(key + ":" + event.kind);
        } catch (error) {
          const status = Number((error as { statusCode?: number }).statusCode || 0);
          if (status === 404 || status === 410) {
            await admin.from("prayer_push_subscriptions").delete().eq("endpoint", sub.endpoint);
          }
          console.error("Push delivery failed", { status, prayer: key, kind: event.kind });
        }
      }
    }
  }
  return { sent: sent.length, activeSubscriptions: subscriptions.length };
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const origin = request.headers.get("origin");
  if (origin && origin !== APP_ORIGIN) return json({ error: "Origin not allowed" }, 403);

  try {
    if (request.method === "GET") {
      const config = await getKeys();
      return json({ publicKey: config.public_key });
    }
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);

    const body = await request.json();
    const action = body?.action;

    if (action === "schedule") {
      const config = await getKeys();
      if (!request.headers.get("x-cron-secret") || request.headers.get("x-cron-secret") !== config.cron_secret) {
        return json({ error: "Unauthorized scheduler" }, 401);
      }
      return json(await runSchedule(config));
    }

    if (action === "subscribe" || action === "update") {
      const subscription = body?.subscription;
      const endpoint = safeEndpoint(subscription?.endpoint);
      if (!endpoint || typeof subscription?.keys?.p256dh !== "string" || typeof subscription?.keys?.auth !== "string") {
        return json({ error: "Invalid push subscription" }, 400);
      }
      const record = {
        endpoint,
        subscription: { endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } },
        adhan: body?.settings?.adhan !== false,
        later: body?.settings?.later !== false,
        updated_at: new Date().toISOString()
      };
      const { error } = await admin.from("prayer_push_subscriptions").upsert(record, { onConflict: "endpoint" });
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "unsubscribe") {
      const endpoint = safeEndpoint(body?.endpoint);
      if (!endpoint) return json({ error: "Invalid endpoint" }, 400);
      const { error } = await admin.from("prayer_push_subscriptions").delete().eq("endpoint", endpoint);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "test") {
      const endpoint = safeEndpoint(body?.endpoint);
      if (!endpoint) return json({ error: "Invalid endpoint" }, 400);
      const config = await getKeys();
      const { data: row, error } = await admin.from("prayer_push_subscriptions").select("subscription").eq("endpoint", endpoint).maybeSingle();
      if (error) throw error;
      if (!row) return json({ error: "Subscription not found" }, 404);
      await deliver(row.subscription, config, "سَكينة · الإشعارات مفعّلة", "سيصلك تذكير الصلاة حتى لو كان التطبيق مغلقًا.", "sakina-test");
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    console.error("Sakina push error", error);
    return json({ error: "Push service temporarily unavailable" }, 500);
  }
});