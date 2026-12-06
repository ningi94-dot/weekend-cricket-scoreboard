import { deliveryRuns, type DeliveryRow, type InningsRow, type MatchRow } from "@/lib/cricket/stats";
import { fetchAllPages, fetchAllPagesByIdChunks } from "@/lib/supabase/fetch-all";
import { getSupabaseServiceClient } from "@/lib/supabase/server";

export async function recalculateMatchResult(matchId: string, match: MatchRow) {
  const supabase = getSupabaseServiceClient();
  const innings = await fetchAllPages<InningsRow>((from, to) => supabase.from("innings").select("*").eq("match_id", matchId).order("innings_number").range(from, to));
  const inningsIds = innings.map((row) => row.id);
  if (!inningsIds.length) return;
  const deliveries = await fetchAllPagesByIdChunks<DeliveryRow>(
    inningsIds,
    (ids, from, to) => supabase.from("deliveries").select("*").in("innings_id", ids).order("innings_id").order("sequence_number").range(from, to),
  );
  const totals = new Map<string, number>();
  for (const delivery of deliveries) totals.set(delivery.innings_id, (totals.get(delivery.innings_id) ?? 0) + deliveryRuns(delivery));

  const first = innings.find((row) => row.innings_kind !== "super_over" && row.innings_number === 1);
  const second = innings.find((row) => row.innings_kind !== "super_over" && row.innings_number === 2);
  if (!first || !second) return;
  const firstTotal = totals.get(first.id) ?? 0;
  const secondTotal = totals.get(second.id) ?? 0;
  const { error: targetError } = await supabase.from("innings").update({ target_runs: firstTotal + 1 }).eq("id", second.id);
  if (targetError) throw targetError;
  if (second.status !== "completed") return;

  if (secondTotal !== firstTotal) {
    const winner = secondTotal > firstTotal ? teamName(match, second.batting_team_side) : teamName(match, oppositeSide(second.batting_team_side));
    await updateMatch(matchId, { status: "completed", winner, tie_break_status: "none", result_method: "regulation" });
    return;
  }

  const superOvers = innings.filter((row) => row.innings_kind === "super_over");
  const rounds = [...new Set(superOvers.map((row) => row.super_over_round).filter((round): round is number => Boolean(round)))].sort((a, b) => a - b);
  for (const round of rounds) {
    const pair = superOvers.filter((row) => row.super_over_round === round).sort((a, b) => a.innings_number - b.innings_number);
    if (pair.length > 1) {
      const target = (totals.get(pair[0].id) ?? 0) + 1;
      const { error } = await supabase.from("innings").update({ target_runs: target }).eq("id", pair[1].id);
      if (error) throw error;
    }
  }

  const latestRound = rounds.at(-1);
  const latest = latestRound ? superOvers.filter((row) => row.super_over_round === latestRound).sort((a, b) => a.innings_number - b.innings_number) : [];
  if (latest.length === 2 && latest.every((row) => row.status === "completed")) {
    const firstSuperTotal = totals.get(latest[0].id) ?? 0;
    const secondSuperTotal = totals.get(latest[1].id) ?? 0;
    if (firstSuperTotal !== secondSuperTotal) {
      const winner = secondSuperTotal > firstSuperTotal ? teamName(match, latest[1].batting_team_side) : teamName(match, latest[0].batting_team_side);
      await updateMatch(matchId, { status: "completed", winner, tie_break_status: "none", result_method: "super_over" });
      return;
    }
    if (match.status === "completed" && match.winner === "Tie") {
      await updateMatch(matchId, { status: "completed", winner: "Tie", tie_break_status: "none", result_method: "tie" });
      return;
    }
    await updateMatch(matchId, { status: "live", winner: null, tie_break_status: "awaiting_decision", result_method: null });
    return;
  }
  if (latest.length === 1) {
    await updateMatch(matchId, { status: "live", winner: null, tie_break_status: "super_over", result_method: null });
    return;
  }
  if (match.status === "completed" && match.winner === "Tie") {
    await updateMatch(matchId, { status: "completed", winner: "Tie", tie_break_status: "none", result_method: "tie" });
    return;
  }
  await updateMatch(matchId, { status: "live", winner: null, tie_break_status: "awaiting_decision", result_method: null });
}

async function updateMatch(matchId: string, values: Pick<MatchRow, "status" | "winner" | "tie_break_status" | "result_method">) {
  const supabase = getSupabaseServiceClient();
  const { error } = await supabase.from("matches").update(values).eq("id", matchId);
  if (error) throw error;
}

function teamName(match: Pick<MatchRow, "team_a_name" | "team_b_name">, side: "a" | "b") {
  return side === "a" ? match.team_a_name : match.team_b_name;
}

function oppositeSide(side: "a" | "b") {
  return side === "a" ? "b" : "a";
}
