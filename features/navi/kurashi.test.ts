// お客様ポータルからの解約。別の人の契約を解約しないこと・二度押し・月またぎを固定する。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mem = vi.hoisted(() => ({ rows: [] as any[], incomplete: new Set<string>(), canceled: [] as string[], today: "2026-12-29", sheetOk: true }));
vi.mock("server-only", () => ({}));
vi.mock("@/shared/db/service", () => ({
  createSupabaseService: () => ({ from: () => ({ select: () => ({ or: (q: string) => ({
    limit: async () => ({ data: mem.rows.filter((r) => q.split(",").some((x) => String(r.saf_case_no ?? "").startsWith(x.slice("saf_case_no.like.".length, -1)))), error: null }) }) }) }) }),
}));
vi.mock("@/features/payments/store", () => ({ getIncompleteContractIds: async (ids: string[]) => new Set(ids.filter((x) => mem.incomplete.has(x))) }));
vi.mock("@/features/payments/billing-config", async (orig) => ({
  ...(await orig<any>()), todayJst: () => mem.today, loadBillingPolicy: async () => ({ cancelPolicy: "end_of_month" }),
}));
vi.mock("@/features/payments/billing", () => ({
  cancelSubscription: async (id: string) => {
    mem.canceled.push(id);
    Object.assign(mem.rows.find((r) => r.account_id === id), { status: "canceled", canceled_at: `${mem.today}T03:00:00Z` });
    return { ok: true, effectiveUntil: "2026-12-31", sheetOk: mem.sheetOk };
  },
}));
const { lookKurashi, cancelKurashi } = await import("./kurashi");
const { naviSign } = await import("./auth");
const { POST } = await import("@/app/api/navi/kurashi/route");

const A = "006RB00000AAAAAYAX", B = "006RB00000BBBBBYAX", TEL = "09000000001";
const row = (o: any = {}) => ({ id: "c1", account_id: "MR1", plan_name: "暮らし安心プラス", status: "active", saf_case_no: A, contact_phone: "090-0000-0001", canceled_at: null, ...o });
beforeEach(() => { mem.rows = [row()]; mem.incomplete.clear(); mem.canceled = []; mem.today = "2026-12-29"; mem.sheetOk = true; });

describe("どの契約か", () => {
  it("案件IDと電話番号の両方が合うときだけ（15桁・ハイフンのちがいは同じ）", async () => {
    expect(await lookKurashi([A], [TEL])).toEqual({ state: "ok", plan: "暮らし安心プラス", until: "2026-12-31" });
    expect((await lookKurashi([A.slice(0, 15), B], ["0300000000", TEL])).state).toBe("ok");
    expect((await lookKurashi([B], [TEL])).state).toBe("no");
    expect((await lookKurashi([A], ["09000000002"])).state).toBe("no");
    expect((await lookKurashi([A.toLowerCase().replace("rb", "RB")], [TEL])).state).toBe("no");
  });
  it("空の電話番号どうしを同じとみなさない", async () => {
    mem.rows = [row({ contact_phone: null })];
    expect((await lookKurashi([A], ["", "-"])).state).toBe("no");
  });
  it("2つある・支払いが止まっている・申込未完了は、解約しない", async () => {
    for (const rows of [[row(), row({ id: "c2", account_id: "MR2" })], [row({ status: "delinquent" })], [row({ status: "card_expired" })]]) {
      mem.rows = rows;
      expect((await cancelKurashi([A], [TEL], "2026-12-31")).state).toBe("call");
    }
    mem.rows = [row()]; mem.incomplete.add("c1");
    expect((await cancelKurashi([A], [TEL], "2026-12-31")).state).toBe("no");
    expect(mem.canceled).toEqual([]);
  });
  it("解約したあと入り直した方は、いまの契約", async () => {
    mem.rows = [row({ status: "canceled", canceled_at: "2026-10-05T00:00:00Z" }), row({ id: "c2", account_id: "MR2" })];
    await cancelKurashi([A], [TEL], "2026-12-31");
    expect(mem.canceled).toEqual(["MR2"]);
  });
});

describe("解約", () => {
  it("解約して、もう一度押しても1回だけ", async () => {
    expect(await cancelKurashi([A], [TEL], "2026-12-31")).toEqual({ state: "done", plan: "暮らし安心プラス", until: "2026-12-31", sheet: true });
    expect((await cancelKurashi([A], [TEL], "2026-12-31")).state).toBe("done");
    expect(mem.canceled).toEqual(["MR1"]);
  });
  it("画面で見た日と違えば（月をまたいだ）解約しない", async () => {
    mem.today = "2027-01-01";
    expect(await cancelKurashi([A], [TEL], "2026-12-31")).toMatchObject({ state: "changed", until: "2027-01-31" });
    expect(mem.canceled).toEqual([]);
  });
  it("シートに書けなかったら sheet=false（解約は済んでいる）", async () => {
    mem.sheetOk = false;
    expect(await cancelKurashi([A], [TEL], "2026-12-31")).toMatchObject({ state: "done", sheet: false });
  });
});

describe("口", () => {
  const key = "k".repeat(40), saved = process.env.NAVI_KURASHI_KEY;
  afterEach(() => { if (saved === undefined) delete process.env.NAVI_KURASHI_KEY; else process.env.NAVI_KURASHI_KEY = saved; });
  const call = (d: any, o: any = {}) => {
    const body = JSON.stringify(d), at = String(Math.floor(Date.now() / 1000) - (o.old ?? 0));
    return POST(new Request("http://x/api/navi/kurashi", { method: "POST", body: o.body ?? body, headers: { "x-navi-time": at, "x-navi-sign": naviSign(o.key ?? key, at, o.path ?? "/api/navi/kurashi", body) } }));
  };
  const good = { do: "cancel", cases: [A], tels: [TEL], until: "2026-12-31" };
  it("合言葉が無い・違う・古い・書きかえた・別の口の署名は通さない", async () => {
    delete process.env.NAVI_KURASHI_KEY;
    expect((await call(good)).status).toBe(503);
    process.env.NAVI_KURASHI_KEY = "short";
    expect((await call(good, { key: "short" })).status).toBe(503);
    process.env.NAVI_KURASHI_KEY = key;
    for (const o of [{ key: "x".repeat(40) }, { old: 400 }, { body: JSON.stringify({ ...good, cases: [B] }) }, { path: "/navi/me" }]) expect((await call(good, o)).status).toBe(403);
    expect(mem.canceled).toEqual([]);
  });
  it("署名は OrBit（Python の navi_api.sign）と同じ", () => {
    expect(naviSign(key, "1800000000", "/api/navi/kurashi", '{"do": "look", "cases": ["006RB00000AAAAAYAX"]}'))
      .toBe("ad0e558c219cce3699b2df0ca313600b737f964de2ed1372b77bafe9f11f5738");
  });
  it("形のちがう中身は受けない・正しければ解約（会員IDは返さない）", async () => {
    process.env.NAVI_KURASHI_KEY = key;
    for (const d of [{ ...good, cases: ["%"] }, { ...good, cases: [] }, { ...good, tels: [] }, { ...good, until: "" }, { ...good, do: "x" }]) expect((await call(d)).status).toBe(400);
    const r = await call(good);
    expect(r.status).toBe(200);
    const t = await r.text();
    expect(t).not.toContain("MR1");
    expect(JSON.parse(t).state).toBe("done");
  });
});
