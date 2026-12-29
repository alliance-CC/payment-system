import { createHmac, timingSafeEqual } from "crypto";

// OrBit（社内のBPOポータル）から呼ぶ口の合言葉。お客様ポータル「ライフラインナビ」の解約ボタンのため（担当者 2026-12-29）。
//   NAVI_KURASHI_KEY … OrBit の Environment Variables と同じ値（32文字以上）。未設定・短いなら誰も通さない。
//   ⚠️ 解約（元に戻せない）ができる口なので、読むだけのエンカンAIの合言葉（ENKAN_API_TOKEN）とは別に持つ。
//   署名 = HMAC-SHA256(合言葉, "時刻\nパス\n" + 本文)。5分より古いものは受けない。
//   ⭐ OrBit の navi_api.py と同じ作り（片方だけ直さない）。
const WINDOW_SEC = 300;

export function naviKeyConfigured(): boolean {
  return (process.env.NAVI_KURASHI_KEY ?? "").trim().length >= 32;
}

export function naviSign(key: string, at: string, path: string, body: string): string {
  return createHmac("sha256", key).update(`${at}\n${path}\n`).update(body).digest("hex");
}

export function naviSigned(at: string | null, sign: string | null, path: string, body: string,
                           nowSec = Date.now() / 1000): boolean {
  if (!naviKeyConfigured() || !/^\d{1,12}$/.test(at ?? "") || Math.abs(nowSec - Number(at)) > WINDOW_SEC) return false;
  const a = Buffer.from(sign ?? "");
  const b = Buffer.from(naviSign(process.env.NAVI_KURASHI_KEY!.trim(), at!, path, body));
  return a.length === b.length && timingSafeEqual(a, b);
}
