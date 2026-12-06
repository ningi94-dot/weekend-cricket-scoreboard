import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/error-response";
import { deliveryRuns, type DeliveryRow } from "@/lib/cricket/stats";
import { requireScorerSession } from "@/lib/scorer/session";
import { fetchAllPages } from "@/lib/supabase/fetch-all";
import { getSupabaseServiceClient } from "@/lib/supabase/server";

type TeamSide = "a" | "b";
type StartBody = {
  action?: "start_round" | "start_chase" | "record_tie";
  battingSide?: TeamSide;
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
    const body = await request.json().catch(() => ({})) as StartBody;
    const supabase = getSupabaseServiceClient();
    const [matchResult, inningsResult, squadResult] = await Promise.all([
      supabase.from("matches").select("*").eq("id", matchId).single(),
      supabase.from("innings").select("*").eq("match_id", matchId).order("innings_number"),
      supabase.from("match_squads").select("player_id,team_side").eq("match_id", matchId),
    ]);
    const match = matchResult.data;
    const innings = inningsResult.data ?? [];
    const squads = squadResult.data ?? [];
    if (matchResult.error || !match) return NextResponse.json({ message: "Match not found." }, { status: 404 });
    if (inningsResult.error) throw inningsResult.error;
    if (squadResult.error) throw squadResult.error;

    if (body.action === "record_tie") {
      if (match.status !== "live" || match.tie_break_status !== "awaiting_decision") {
        return NextResponse.json({ message: "This match is not waiting for a tie decision." }, { status: 409 });
      }
      const { data: updatedMatch, error } = await supabase.from("matches").update({
        status: "completed",
        winner: "Tie",
        tie_break_status: "none",
        result_method: "tie",
      }).eq("id", matchId).select("*").single();
      if (error) throw error;
      return NextResponse.json({ match: updatedMatch });
    }

    if (match.status !== "live") return NextResponse.json({ message: "A Super Over can only be started in a live tied match." }, { status: 409 });
    if (innings.some((row) => row.status === "in_progress")) return NextResponse.json({ message: "Finish the current innings first." }, { status: 409 });

    if (body.action === "start_round") {
      if (match.tie_break_status !== "awaiting_decision") return NextResponse.json({ message: "This match is not waiting for a Super Over decision." }, { status: 409 });
      if (body.battingSide !== "a" && body.battingSide !== "b") return NextResponse.json({ message: "Choose which team bats first in the Super Over." }, { status: 400 });
      const selectionError = validateSelection(body, body.battingSide, squads, match);
      if (selectionError) return NextResponse.json({ message: selectionError }, { status: 400 });

      const round = Math.max(0, ...innings.filter((row) => row.innings_kind === "super_over").map((row) => row.super_over_round ?? 0)) + 1;
      const inningsNumber = Math.max(0, ...innings.map((row) => row.innings_number)) + 1;
      const { data: inningsRow, error: insertError } = await supabase.from("innings").insert(newSuperOverInnings(matchId, inningsNumber, round, body.battingSide, body)).select("*").single();
      if (insertError) throw insertError;
      const { error: matchUpdateError } = await supabase.from("matches").update({ tie_break_status: "super_over", winner: null, result_method: null }).eq("id", matchId);
      if (matchUpdateError) throw matchUpdateError;
      return NextResponse.json({ innings: inningsRow });
    }

    if (body.action === "start_chase") {
      if (match.tie_break_status !== "super_over") return NextResponse.json({ message: "No Super Over chase is ready to start." }, { status: 409 });
      const superOvers = innings.filter((row) => row.innings_kind === "super_over");
      const round = Math.max(0, ...superOvers.map((row) => row.super_over_round ?? 0));
      const roundInnings = superOvers.filter((row) => row.super_over_round === round);
      if (roundInnings.length !== 1 || roundInnings[0].status !== "completed") return NextResponse.json({ message: "The first Super Over innings must be completed before the chase." }, { status: 409 });
      const first = roundInnings[0];
      const battingSide = oppositeSide(first.batting_team_side);
      const selectionError = validateSelection(body, battingSide, squads, match);
      if (selectionError) return NextResponse.json({ message: selectionError }, { status: 400 });
      const deliveries = await fetchAllPages<DeliveryRow>((from, to) => supabase.from("deliveries").select("*").eq("innings_id", first.id).order("sequence_number").range(from, to));
      const target = deliveries.reduce((total, delivery) => total + deliveryRuns(delivery), 0) + 1;
      const inningsNumber = Math.max(0, ...innings.map((row) => row.innings_number)) + 1;
      const row = { ...newSuperOverInnings(matchId, inningsNumber, round, battingSide, body), target_runs: target };
      const { data: inningsRow, error: insertError } = await supabase.from("innings").insert(row).select("*").single();
      if (insertError) throw insertError;
      return NextResponse.json({ innings: inningsRow });
    }

    return NextResponse.json({ message: "Choose a valid tie-break action." }, { status: 400 });
  } catch (error) {
    return apiErrorResponse(error, "Unable to update the Super Over.");
  }
}

function newSuperOverInnings(matchId: string, inningsNumber: number, round: number, battingSide: TeamSide, body: StartBody) {
  return {
    match_id: matchId,
    batting_team_side: battingSide,
    innings_number: inningsNumber,
    innings_kind: "super_over" as const,
    super_over_round: round,
    max_legal_balls: 6,
    status: "in_progress" as const,
    striker_id: body.strikerId!,
    non_striker_id: body.nonStrikerId || null,
    bowler_id: body.bowlerId!,
    wicket_keeper_id: body.wicketKeeperId!,
    umpire_id: body.umpireId!,
    started_at: new Date().toISOString(),
  };
}

function validateSelection(body: StartBody, battingSide: TeamSide, squads: { player_id: string; team_side: string }[], match: { single_batter_mode: boolean; joker_enabled: boolean; joker_player_id: string | null }) {
  const nonStrikerId = body.nonStrikerId || null;
  if (!body.strikerId || (!match.single_batter_mode && !nonStrikerId) || !body.bowlerId || !body.wicketKeeperId || !body.umpireId) {
    return match.single_batter_mode ? "Choose striker, bowler, wicket keeper, and umpire. Non-striker is optional." : "Choose both batters, bowler, wicket keeper, and umpire.";
  }
  if (nonStrikerId && body.strikerId === nonStrikerId) return "Striker and non-striker must be different players.";
  const battingPlayers = playerIdsForSide(squads, match, battingSide);
  const bowlingPlayers = playerIdsForSide(squads, match, oppositeSide(battingSide));
  if (!battingPlayers.includes(body.strikerId) || (nonStrikerId && !battingPlayers.includes(nonStrikerId)) || !bowlingPlayers.includes(body.bowlerId) || !bowlingPlayers.includes(body.wicketKeeperId) || !battingPlayers.includes(body.umpireId)) {
    return "Super Over players must belong to the correct teams.";
  }
  if ([body.strikerId, nonStrikerId].filter(Boolean).includes(body.bowlerId) || [body.strikerId, nonStrikerId].filter(Boolean).includes(body.wicketKeeperId)) {
    return "Bowler and wicket keeper cannot also be current batters.";
  }
  return null;
}

function oppositeSide(side: TeamSide): TeamSide {
  return side === "a" ? "b" : "a";
}

function playerIdsForSide(squads: { player_id: string; team_side: string }[], match: { joker_enabled?: boolean | null; joker_player_id?: string | null }, side: TeamSide) {
  const ids = squads.filter((row) => row.team_side === side).map((row) => row.player_id);
  if (match.joker_enabled && match.joker_player_id && !ids.includes(match.joker_player_id)) ids.push(match.joker_player_id);
  return ids;
}
