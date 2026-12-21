import { NextResponse } from "next/server";
import { apiErrorResponse } from "@/lib/api/error-response";
import { requireScorerSession } from "@/lib/scorer/session";
import { fetchAllPages } from "@/lib/supabase/fetch-all";
import { getSupabaseServiceClient } from "@/lib/supabase/server";

type PatchBody = {
  singleBatterMode?: boolean;
  teamAName?: string;
  teamBName?: string;
  startTime?: string | null;
  location?: string;
  oversPerInnings?: number;
  countsTowardCareerStats?: boolean;
  playerOfMatchId?: string | null;
};

export async function PATCH(request: Request, context: { params: Promise<{ matchId: string }> }) {
  try {
    const { matchId } = await context.params;
    const body = await request.json().catch(() => ({})) as PatchBody;
    const updatesPublicPreStartInfo =
      body.teamAName !== undefined ||
      body.teamBName !== undefined ||
      body.startTime !== undefined ||
      body.location !== undefined ||
      body.oversPerInnings !== undefined;
    const updatesCareerStats = typeof body.countsTowardCareerStats === "boolean";
    const updatesPlayerOfMatch = body.playerOfMatchId !== undefined;
    if (updatesCareerStats || updatesPlayerOfMatch || !updatesPublicPreStartInfo || typeof body.singleBatterMode === "boolean") {
      await requireScorerSession();
    }

    const supabase = getSupabaseServiceClient();
    const { data: match, error: matchError } = await supabase.from("matches").select("*").eq("id", matchId).single();
    if (matchError || !match) return NextResponse.json({ message: "Match not found." }, { status: 404 });

    const update: {
      single_batter_mode?: boolean;
      team_a_name?: string;
      team_b_name?: string;
      start_time?: string | null;
      location?: string;
      overs_per_innings?: number;
      toss_winner?: string | null;
      counts_toward_career_stats?: boolean;
      player_of_match_id?: string | null;
    } = {};

    if (typeof body.singleBatterMode === "boolean") {
      update.single_batter_mode = body.singleBatterMode;
    }

    if (updatesCareerStats) {
      if (match.tournament_id && body.countsTowardCareerStats === false) {
        return NextResponse.json({ message: "Tournament matches must count toward player career statistics." }, { status: 409 });
      }
      update.counts_toward_career_stats = body.countsTowardCareerStats;
    }

    if (updatesPlayerOfMatch) {
      if (match.status !== "completed") {
        return NextResponse.json({ message: "Man of the match can be assigned only after the match is completed." }, { status: 409 });
      }
      const playerId = typeof body.playerOfMatchId === "string" && body.playerOfMatchId.trim() ? body.playerOfMatchId.trim() : null;
      if (playerId && playerId !== match.joker_player_id) {
        const { data: squadPlayer, error: squadError } = await supabase
          .from("match_squads")
          .select("player_id")
          .eq("match_id", matchId)
          .eq("player_id", playerId)
          .maybeSingle();
        if (squadError) throw squadError;
        if (!squadPlayer) {
          return NextResponse.json({ message: "Choose a player who participated in this match." }, { status: 400 });
        }
      }
      update.player_of_match_id = playerId;
    }

    if (updatesPublicPreStartInfo) {
      if (match.status === "completed") {
        return NextResponse.json({ message: "Match info cannot be changed after the match is completed." }, { status: 409 });
      }
      if (body.teamAName !== undefined) {
        const teamAName = body.teamAName.trim();
        if (teamAName.length < 1 || teamAName.length > 80) {
          return NextResponse.json({ message: "Team A name must be between 1 and 80 characters." }, { status: 400 });
        }
        update.team_a_name = teamAName;
        if (match.toss_winner === match.team_a_name) update.toss_winner = teamAName;
      }
      if (body.teamBName !== undefined) {
        const teamBName = body.teamBName.trim();
        if (teamBName.length < 1 || teamBName.length > 80) {
          return NextResponse.json({ message: "Team B name must be between 1 and 80 characters." }, { status: 400 });
        }
        update.team_b_name = teamBName;
        if (match.toss_winner === match.team_b_name) update.toss_winner = teamBName;
      }
      if ((update.team_a_name ?? match.team_a_name).toLowerCase() === (update.team_b_name ?? match.team_b_name).toLowerCase()) {
        return NextResponse.json({ message: "Team names must be different." }, { status: 400 });
      }
      if (body.startTime !== undefined) {
        const startTime = body.startTime?.trim() ?? "";
        if (startTime && !/^([01]\d|2[0-3]):[0-5]\d$/.test(startTime)) {
          return NextResponse.json({ message: "Start time must use HH:MM format." }, { status: 400 });
        }
        update.start_time = startTime || null;
      }
      if (body.location !== undefined) {
        const location = body.location.trim();
        if (location.length < 1 || location.length > 200) {
          return NextResponse.json({ message: "Venue must be between 1 and 200 characters." }, { status: 400 });
        }
        update.location = location;
      }
      if (body.oversPerInnings !== undefined) {
        const overs = Number(body.oversPerInnings);
        if (!Number.isInteger(overs) || overs < 1 || overs > 100) {
          return NextResponse.json({ message: "Overs must be a whole number between 1 and 100." }, { status: 400 });
        }
        if (match.status === "live" && overs < match.overs_per_innings) {
          return NextResponse.json({ message: "Overs can only be increased during a live match." }, { status: 409 });
        }
        update.overs_per_innings = overs;
      }
    }

    if (!Object.keys(update).length) {
      return NextResponse.json({ message: "Choose a match setting to update." }, { status: 400 });
    }

    const { data: updatedMatch, error: updateError } = await supabase
      .from("matches")
      .update(update)
      .eq("id", matchId)
      .select("*")
      .single();
    if (updateError) throw updateError;

    if (match.status === "live" && update.overs_per_innings && update.overs_per_innings > match.overs_per_innings) {
      const { error: activeLimitError } = await supabase
        .from("innings")
        .update({ max_legal_balls: update.overs_per_innings * 6 })
        .eq("match_id", matchId)
        .eq("innings_kind", "regulation")
        .eq("status", "in_progress");
      if (activeLimitError) throw activeLimitError;
      await reopenLatestOverLimitInnings(matchId, match.overs_per_innings, update.overs_per_innings);
    }

    return NextResponse.json({ match: updatedMatch });
  } catch (error) {
    return apiErrorResponse(error, "Unable to update match settings.");
  }
}

async function reopenLatestOverLimitInnings(matchId: string, oldOvers: number, newOvers: number) {
  const supabase = getSupabaseServiceClient();
  const { data: inningsRows, error: inningsError } = await supabase
    .from("innings")
    .select("*")
    .eq("match_id", matchId)
    .order("innings_number", { ascending: false });
  if (inningsError) throw inningsError;
  const innings = inningsRows ?? [];
  if (innings.some((row) => row.status === "in_progress")) return;
  const latest = innings[0];
  if (!latest || latest.status !== "completed") return;
  const deliveries = await fetchAllPages<{ is_legal_delivery: boolean }>((from, to) => supabase
    .from("deliveries")
    .select("is_legal_delivery")
    .eq("innings_id", latest.id)
    .range(from, to));
  const legalBalls = deliveries.filter((delivery) => delivery.is_legal_delivery).length;
  if (legalBalls < oldOvers * 6 || legalBalls >= newOvers * 6) return;
  const overCompleted = legalBalls > 0 && legalBalls % 6 === 0;
  const { error: updateError } = await supabase
    .from("innings")
    .update({
      status: "in_progress",
      completed_at: null,
      max_legal_balls: newOvers * 6,
      bowler_id: overCompleted ? null : latest.bowler_id,
      pending_action: overCompleted ? "next_bowler" : null,
      pending_previous_bowler_id: overCompleted ? latest.bowler_id : null,
      pending_completed_over: overCompleted ? legalBalls / 6 : null,
    })
    .eq("id", latest.id);
  if (updateError) throw updateError;
  if (latest.innings_kind !== "super_over" && latest.innings_number === 2) {
    const { error: matchUpdateError } = await supabase.from("matches").update({ winner: null, tie_break_status: "none", result_method: null }).eq("id", matchId);
    if (matchUpdateError) throw matchUpdateError;
  }
}

export async function DELETE(request: Request, context: { params: Promise<{ matchId: string }> }) {
  try {
    await requireScorerSession();
    const { matchId } = await context.params;
    const body = await request.json().catch(() => ({})) as { confirmLive?: boolean };
    const supabase = getSupabaseServiceClient();
    const { data: match, error: matchError } = await supabase.from("matches").select("*").eq("id", matchId).single();
    if (matchError || !match) return NextResponse.json({ message: "Match not found." }, { status: 404 });
    if (match.status === "live" && !body.confirmLive) {
      return NextResponse.json({ message: "Confirm live match deletion before deleting." }, { status: 409 });
    }

    const { error } = await supabase.from("matches").delete().eq("id", matchId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error, "Unable to delete this match.");
  }
}
