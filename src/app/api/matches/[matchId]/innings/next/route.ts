import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/error-response";
import { deliveryRuns, type DeliveryRow } from "@/lib/cricket/stats";
import { requireScorerSession } from "@/lib/scorer/session";
import { fetchAllPages } from "@/lib/supabase/fetch-all";
import { getSupabaseServiceClient } from "@/lib/supabase/server";

type NextInningsBody = {
  strikerId?: string;
  nonStrikerId?: string | null;
  bowlerId?: string;
  wicketKeeperId?: string;
  umpireId?: string;
};

export async function POST(request: Request, context: { params: Promise<{ matchId: string }> }) {
  try {
    await requireScorerSession();
    const { matchId } = await context.params;
    const body = await request.json().catch(() => ({})) as NextInningsBody;

    const supabase = getSupabaseServiceClient();
    const { data: match, error: matchError } = await supabase.from("matches").select("*").eq("id", matchId).single();
    if (matchError || !match) return NextResponse.json({ message: "Match not found." }, { status: 404 });
    if (match.status !== "live") return NextResponse.json({ message: "Second innings can only start in a live match." }, { status: 409 });
    const allowNoNonStriker = Boolean(match.single_batter_mode);
    const nonStrikerId = body.nonStrikerId || null;
    if (!body.strikerId || (!allowNoNonStriker && !nonStrikerId) || !body.bowlerId || !body.wicketKeeperId || !body.umpireId) {
      return NextResponse.json({ message: allowNoNonStriker ? "Choose second-innings striker, bowler, wicket keeper, and umpire. Non-striker is optional." : "Choose second-innings openers, bowler, wicket keeper, and umpire." }, { status: 400 });
    }
    if (nonStrikerId && body.strikerId === nonStrikerId) {
      return NextResponse.json({ message: "Striker and non-striker must be different players." }, { status: 400 });
    }

    const { data: inningsRows, error: inningsError } = await supabase.from("innings").select("*").eq("match_id", matchId).order("innings_number");
    if (inningsError) throw inningsError;
    const innings = inningsRows ?? [];
    const firstInnings = innings.find((row) => row.innings_number === 1);
    const secondInnings = innings.find((row) => row.innings_number === 2);
    if (!firstInnings || firstInnings.status !== "completed") return NextResponse.json({ message: "First innings must be completed before starting the chase." }, { status: 400 });
    if (secondInnings) return NextResponse.json({ message: "Second innings has already been created." }, { status: 409 });

    const firstDeliveries = await fetchAllPages<DeliveryRow>((from, to) => supabase.from("deliveries").select("*").eq("innings_id", firstInnings.id).order("sequence_number").range(from, to));
    const firstTotal = firstDeliveries.reduce((sum, delivery) => sum + deliveryRuns(delivery), 0);
    const battingSide = oppositeSide(firstInnings.batting_team_side);

    const { data: squads, error: squadError } = await supabase.from("match_squads").select("*").eq("match_id", matchId);
    if (squadError) throw squadError;
    const battingPlayers = playerIdsForSide(squads ?? [], match, battingSide);
    const bowlingPlayers = playerIdsForSide(squads ?? [], match, oppositeSide(battingSide));
    if (!battingPlayers.includes(body.strikerId) || (nonStrikerId && !battingPlayers.includes(nonStrikerId)) || !bowlingPlayers.includes(body.bowlerId) || !bowlingPlayers.includes(body.wicketKeeperId) || !battingPlayers.includes(body.umpireId)) {
      return NextResponse.json({ message: "Second-innings players must belong to the correct teams." }, { status: 400 });
    }
    const currentBatters = [body.strikerId, nonStrikerId].filter(Boolean);
    if (currentBatters.includes(body.bowlerId) || currentBatters.includes(body.wicketKeeperId)) {
      return NextResponse.json({ message: "Bowler and wicket keeper cannot also be current batters." }, { status: 400 });
    }

    const { data: inningsRow, error: insertError } = await supabase.from("innings").insert({
      match_id: matchId,
      batting_team_side: battingSide,
      innings_number: 2,
      innings_kind: "regulation",
      max_legal_balls: match.regulation_second_innings_max_legal_balls ?? match.overs_per_innings * 6,
      status: "in_progress",
      target_runs: firstTotal + 1,
      striker_id: body.strikerId,
      non_striker_id: nonStrikerId,
      bowler_id: body.bowlerId,
      wicket_keeper_id: body.wicketKeeperId,
      umpire_id: body.umpireId,
      started_at: new Date().toISOString(),
    }).select("*").single();
    if (insertError) throw insertError;

    return NextResponse.json({ innings: inningsRow });
  } catch (error) {
    return apiErrorResponse(error, "Unable to start second innings.");
  }
}

function oppositeSide(side: "a" | "b") {
  return side === "a" ? "b" : "a";
}

function playerIdsForSide(squads: { player_id: string; team_side: string }[], match: { joker_enabled?: boolean | null; joker_player_id?: string | null }, side: "a" | "b") {
  const ids = squads.filter((row) => row.team_side === side).map((row) => row.player_id);
  if (match.joker_enabled && match.joker_player_id && !ids.includes(match.joker_player_id)) ids.push(match.joker_player_id);
  return ids;
}
