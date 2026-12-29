import { NextResponse } from "next/server";
import { naviKeyConfigured, naviSigned } from "@/features/navi/auth";
import { cancelKurashi, lookKurashi } from "@/features/navi/kurashi";
import { CASE_ID_RE } from "@/features/payments/saf-fill";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const PATH = "/api/navi/kurashi";
const HEAD = { "Cache-Control": "no-store" };

// お客様ポータルの「暮らし安心」の解約（OrBit だけが、署名つきで呼ぶ）。
//   POST /api/navi/kurashi  {"do": "look" | "cancel", "cases": [案件ID…], "tels": [電話番号…], "until"?: "YYYY-MM-DD"}
//   返事 {"state": ok＝解約できる／done＝解約済み／call＝人が見る／no＝見つからない／changed＝日付が変わった, "plan", "until", "sheet"}
//   会員ID・お名前・カードのことは返さない。
export async function POST(req: Request) {
  if (!naviKeyConfigured()) return NextResponse.json({ error: "disabled" }, { status: 503, headers: HEAD });
  const body = await req.text();
  if (body.length > 8000) return NextResponse.json({ error: "too-big" }, { status: 413, headers: HEAD });
  if (!naviSigned(req.headers.get("x-navi-time"), req.headers.get("x-navi-sign"), PATH, body)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 403, headers: HEAD });
  }
  let d: any;
  try { d = JSON.parse(body); } catch { d = null; }
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? "")) : []);
  const cases = list(d?.cases), tels = list(d?.tels);
  if (!cases.length || cases.length > 50 || !cases.every((x) => CASE_ID_RE.test(x)) || !tels.length || tels.length > 20
      || !["look", "cancel"].includes(d?.do) || (d.do === "cancel" && !/^\d{4}-\d{2}-\d{2}$/.test(String(d?.until ?? "")))) {
    return NextResponse.json({ error: "bad-request" }, { status: 400, headers: HEAD });
  }
  try {
    return NextResponse.json(d.do === "look" ? await lookKurashi(cases, tels) : await cancelKurashi(cases, tels, d.until), { headers: HEAD });
  } catch (e: any) {
    console.error("[navi/kurashi]", d.do, String(e?.message ?? e).slice(0, 200));
    return NextResponse.json({ state: "error" }, { status: 500, headers: HEAD });
  }
}
