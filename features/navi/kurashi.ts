// お客様ポータルからの解約（担当者 2026-12-29）。
//
// 渡ってくるもの：そのお客様の Salesforce の案件ID（いくつか）と、登録の電話番号。
// 契約を決める条件（別の人を解約しないため、全部そろったときだけ）：
//   ・SAF案件番号 が、渡ってきた案件ID のどれかと同じ（15桁・18桁のちがいは頭15文字で見る）
//   ・申込の電話番号が、渡ってきた電話番号のどれかと同じ（SAF案件番号は人が入れることがあり、打ち間違いがありうる）
//   ・申込未完了（3DS離脱など）ではない
//   ・解約していない契約が、ちょうど1つで、支払いが正常（active）
// どれかが欠ければ state=no／call を返し、ポータルは「お電話ください」と出す。
// 解約の処理は管理ボードの「解約」と同じ cancelSubscription。そのあとの解約エントリーは、エンカンAIがこれまでどおり拾う。
import "server-only";
import { createSupabaseService } from "@/shared/db/service";
import { cancelSubscription } from "@/features/payments/billing";
import { endOfMonth, loadBillingPolicy, todayJst } from "@/features/payments/billing-config";
import { getIncompleteContractIds } from "@/features/payments/store";
import { formatPhoneJp } from "@/features/payments/phone";
import { CASE_ID_RE } from "@/features/payments/saf-fill";

export type NaviRow = {
  id: string; account_id: string; plan_name: string | null; status: string;
  saf_case_no: string | null; contact_phone: string | null; canceled_at: string | null;
};

const digits = (v: unknown) => formatPhoneJp(String(v ?? "")).replace(/\D/g, "");
const id15 = (v: unknown) => String(v ?? "").trim().slice(0, 15);
const jst = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3600_000).toISOString().slice(0, 10);

export type Picked = { state: "ok" | "done" | "call" | "no"; row?: NaviRow };

/** どの契約か（純粋関数・テストする）。 */
export function pickContract(rows: NaviRow[], cases: string[], tels: string[], incomplete: Set<string>): Picked {
  const ids = new Set(cases.map(id15));
  const nums = new Set(tels.map(digits).filter((x) => x.length >= 10));
  const mine = rows.filter((r) =>
    CASE_ID_RE.test(String(r.saf_case_no ?? "").trim()) && ids.has(id15(r.saf_case_no))
    && nums.has(digits(r.contact_phone)) && !incomplete.has(r.id));
  const live = mine.filter((r) => r.status !== "canceled");
  if (live.length > 1) return { state: "call" };                       // 2つ以上：人が見る
  if (live.length === 1) return { state: live[0].status === "active" ? "ok" : "call", row: live[0] };   // 支払いが止まっている契約も人が見る
  const done = mine.filter((r) => r.canceled_at).sort((a, b) => String(b.canceled_at).localeCompare(String(a.canceled_at)));
  return done.length ? { state: "done", row: done[0] } : { state: "no" };
}

async function find(cases: string[], tels: string[]): Promise<Picked> {
  const svc = createSupabaseService();
  const heads = [...new Set(cases.map(id15))];
  const { data, error } = await svc
    .from("payment_contracts")
    .select("id, account_id, plan_name, status, saf_case_no, contact_phone, canceled_at")
    .or(heads.map((x) => `saf_case_no.like.${x}%`).join(","))
    .limit(100);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as NaviRow[];
  return pickContract(rows, cases, tels, await getIncompleteContractIds(rows.map((r) => r.id)));
}

export type NaviResult = { state: "ok" | "done" | "call" | "no" | "changed" | "error"; plan?: string; until?: string; sheet?: boolean };

/** いま解約したら、いつまで使えるか（＝解約の画面に出す日）。解約済みなら、いつまで使えるか。 */
export async function lookKurashi(cases: string[], tels: string[]): Promise<NaviResult> {
  const got = await find(cases, tels);
  if (got.state !== "ok" && got.state !== "done") return { state: got.state };
  const day = got.state === "ok" ? todayJst() : jst(got.row!.canceled_at!);
  const until = (await loadBillingPolicy()).cancelPolicy === "immediate" ? day : endOfMonth(day);
  return { state: got.state, plan: got.row!.plan_name ?? "", until };
}

/** 解約する。until＝お客様が画面で見て「確認しました」とした日。いまと違えば（月をまたいだ など）解約せずに changed。 */
export async function cancelKurashi(cases: string[], tels: string[], until: string): Promise<NaviResult> {
  const now = await lookKurashi(cases, tels);
  if (now.state !== "ok") return now;                                  // もう解約済み（二度押し）なら done
  if (now.until !== until) return { ...now, state: "changed" };
  const got = await find(cases, tels);
  if (got.state !== "ok") return { state: got.state };
  const res = await cancelSubscription(got.row!.account_id);
  if (!res.ok) return { state: "error" };
  // 解約は済んでいる。先方のシートに退会日を書けなかったときは sheet=false（OrBit が Slack で知らせる）
  return { state: "done", plan: now.plan, until: res.effectiveUntil ?? now.until, sheet: res.sheetOk !== false };
}
