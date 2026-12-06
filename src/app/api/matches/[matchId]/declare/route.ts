import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/error-response";
import { requireScorerSession } from "@/lib/scorer/session";
import { getSupabaseServiceClient } from "@/lib/supabase/server";

type DeclareBody = { secondInningsLength?: "same" | "full" };

export async function POST(request: Request, context: { params: Promise<{ matchId: string }> }) {
  try {
    await requireScorerSession();
    const { matchId } = await context.params;
    const body = await request.json().catch(() => ({})) as DeclareBody;
    if (body.secondInningsLength !== "same" && body.secondInningsLength !== "full") {
      return NextResponse.json({ message: "Choose the second-innings length." }, { status: 400 });
    }

    const supabase = getSupabaseServiceClient();
    const [matchResult, inningsResult] = await Promise.all([
      supabase.from("matches").select("id,status,overs_per_innings").eq("id", matchId).single(),
      supabase.from("innings").select("*").eq("match_id", matchId).eq("innings_number", 1).eq("innings_kind", "regulation").single(),
    ]);
    const match = matchResult.data;
    const innings = inningsResult.data;
    if (matchResult.error || !match) return NextResponse.json({ message: "Match not found." }, { status: 404 });
    if (match.status !== "live" || inningsResult.error || !innings || innings.status !== "in_progress") {
      return NextResponse.json({ message: "Only the live first innings can be declared." }, { status: 409 });
    }

    const { data: liveState, error: liveStateError } = await supabase.rpc("get_innings_live_state", { p_innings_id: innings.id }).single();
    if (liveStateError || !liveState) throw liveStateError ?? new Error("Unable to read the current innings.");
    const legalBalls = liveState.legal_balls;
    if (legalBalls < 6 || legalBalls % 6 !== 0) {
      return NextResponse.json({ message: "An innings can only be declared after a completed over." }, { status: 409 });
    }
    const secondInningsMaxLegalBalls = body.secondInningsLength === "same" ? legalBalls : match.overs_per_innings * 6;
    const { error } = await supabase.rpc("declare_first_innings", {
      p_match_id: matchId,
      p_second_innings_max_legal_balls: secondInningsMaxLegalBalls,
    });
    if (error) throw error;
    return NextResponse.json({ ok: true, secondInningsMaxLegalBalls });
  } catch (error) {
    return apiErrorResponse(error, "Unable to declare the innings.");
  }
}

export async function DELETE(_request: Request, context: { params: Promise<{ matchId: string }> }) {
  try {
    await requireScorerSession();
    const { matchId } = await context.params;
    const supabase = getSupabaseServiceClient();
    const { error } = await supabase.rpc("reopen_declared_first_innings", { p_match_id: matchId });
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error, "Unable to reopen the innings.");
  }
}
