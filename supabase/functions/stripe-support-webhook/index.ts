// 応援金の即時更新 (Stripe の通知 → GitHub Actions の「応援金の自動更新」を起動)。
// Stripe から応援の支払い・返金の通知が来たら、署名を確かめて update-support.yml を main で手動実行させる。
// 集計そのものは今までどおり Actions 側 (scripts/update-support.mjs) が Stripe から読み直して行う。
// ここは通知の中身を信用せず、起動の合図にだけ使う (= 金額を受け取らない・保存しない)。
//
// Supabase の Edge Function として JWT 検証なしで配る (Stripe は Supabase の JWT を持たないため。代わりに署名を検証する)。
// 秘密は Supabase の Edge Function Secrets に置く:
//   STRIPE_SUPPORT_WEBHOOK_SECRET … Stripe の Webhook エンドポイントの署名シークレット (whsec_...)
//   GITHUB_SUPPORT_DISPATCH_TOKEN … sekai-nina/meetrail-site だけ、Actions の読み書きだけを許した fine-grained トークン

const REPO = 'sekai-nina/meetrail-site';
const WORKFLOW = 'update-support.yml';
const TOLERANCE_SECONDS = 300;
// 応援金が増減しうる通知だけで起動する (それ以外は 200 で受け流す)
const EVENTS = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'invoice.paid',
  'charge.refunded',
]);

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Stripe-Signature (t=...,v1=...) を検証する。https://docs.stripe.com/webhooks#verify-manually */
export async function isValidSignature(payload: string, header: string | null, secret: string, nowSeconds: number): Promise<boolean> {
  if (!header) return false;
  const parts = header.split(',').map((part) => part.split('='));
  const timestamp = Number(parts.find(([key]) => key === 't')?.[1]);
  const signatures = parts.filter(([key]) => key === 'v1').map(([, value]) => value);
  if (!Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const expected = toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${payload}`)));
  return signatures.some((signature) => timingSafeEqual(signature, expected));
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
  const webhookSecret = Deno.env.get('STRIPE_SUPPORT_WEBHOOK_SECRET');
  const githubToken = Deno.env.get('GITHUB_SUPPORT_DISPATCH_TOKEN');
  if (!webhookSecret || !githubToken) return new Response('not configured', { status: 500 });

  const payload = await req.text();
  const isValid = await isValidSignature(payload, req.headers.get('stripe-signature'), webhookSecret, Math.floor(Date.now() / 1000));
  if (!isValid) return new Response('invalid signature', { status: 400 });

  const event = JSON.parse(payload) as { type?: string };
  if (!event.type || !EVENTS.has(event.type)) return new Response('ignored', { status: 200 });

  const res = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${githubToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'meetrail-support-webhook',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (!res.ok) {
    // 失敗を返すと Stripe が時間をおいて再送する (= 一時的な失敗でも取りこぼさない)
    console.error(`dispatch failed: ${res.status} ${await res.text()}`);
    return new Response('dispatch failed', { status: 502 });
  }
  return new Response('dispatched', { status: 200 });
});
