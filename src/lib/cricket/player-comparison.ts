import { oversAsNumber, summarizePlayer, type MatchRow } from "@/lib/cricket/stats";
import type { PlayerComparisonData } from "@/lib/cricket/player-comparison-data";

export type ComparisonScope = "career" | "tournament" | "recent";
export type PlayerComparisonOptions = { scope: ComparisonScope; tournamentId: string | null; includeCasual: boolean };

export function calculatePlayerComparison(playerId: string, data: PlayerComparisonData, options: PlayerComparisonOptions) {
  const inningsById = new Map(data.innings.map((innings) => [innings.id, innings]));
  const participation = playerMatchIds(playerId, data, inningsById);
  let eligibleMatches = data.matches.filter((match) => match.status === "completed" && (options.includeCasual || match.counts_toward_career_stats));
  if (options.scope === "tournament") eligibleMatches = options.tournamentId ? eligibleMatches.filter((match) => match.tournament_id === options.tournamentId) : [];
  let playerMatches = eligibleMatches.filter((match) => participation.has(match.id));
  if (options.scope === "recent") playerMatches = playerMatches.sort(compareRecentMatches).slice(0, 5);

  const selectedMatchIds = new Set(playerMatches.map((match) => match.id));
  const selectedInnings = data.innings.filter((innings) => selectedMatchIds.has(innings.match_id));
  const selectedInningsIds = new Set(selectedInnings.map((innings) => innings.id));
  const selectedDeliveries = data.deliveries.filter((delivery) => selectedInningsIds.has(delivery.innings_id));
  const summary = summarizePlayer(playerId, { players: data.players, innings: selectedInnings, deliveries: selectedDeliveries });
  const playerSquads = data.squads.filter((row) => row.player_id === playerId && selectedMatchIds.has(row.match_id));
  let wins = 0;
  let captainWins = 0;
  for (const match of playerMatches) {
    if (!match.winner || match.winner === "Tie" || match.joker_player_id === playerId) continue;
    const squad = playerSquads.find((row) => row.match_id === match.id);
    if (!squad) continue;
    const won = (squad.team_side === "a" ? match.team_a_name : match.team_b_name) === match.winner;
    if (won) wins += 1;
    if (won && squad.is_captain) captainWins += 1;
  }
  const keeperCatches = selectedDeliveries.filter((delivery) => {
    if (!delivery.is_wicket || delivery.dismissal !== "caught" || delivery.fielder_id !== playerId) return false;
    return inningsById.get(delivery.innings_id)?.wicket_keeper_id === playerId;
  }).length;

  return {
    matches: playerMatches.length,
    wins,
    captainWins,
    playerOfMatchAwards: playerMatches.filter((match) => match.player_of_match_id === playerId).length,
    battingInnings: summary.innings,
    runs: summary.runs,
    highestScore: summary.highest,
    battingAverage: summary.average,
    strikeRate: summary.strikeRate,
    fours: summary.fours,
    sixes: summary.sixes,
    bowlingInnings: summary.bowlingInnings,
    wickets: summary.wickets,
    bestBowling: summary.bestBowling,
    averageOversPerMatch: playerMatches.length ? oversAsNumber(summary.bowlingBalls) / playerMatches.length : null,
    maidens: summary.maidens,
    economy: summary.economy,
    catches: summary.catches,
    keeperCatches,
    fielderCatches: summary.catches - keeperCatches,
    runOuts: summary.runOuts,
    stumpings: summary.stumpings,
    droppedCatches: summary.droppedCatches,
  };
}

function playerMatchIds(playerId: string, data: PlayerComparisonData, inningsById: Map<string, PlayerComparisonData["innings"][number]>) {
  const ids = new Set(data.squads.filter((row) => row.player_id === playerId).map((row) => row.match_id));
  data.matches.forEach((match) => { if (match.joker_player_id === playerId) ids.add(match.id); });
  for (const delivery of data.deliveries) {
    const involved = delivery.striker_id === playerId || delivery.non_striker_id === playerId || delivery.bowler_id === playerId || delivery.fielder_id === playerId || delivery.catch_drop_fielder_id === playerId;
    if (involved) {
      const matchId = inningsById.get(delivery.innings_id)?.match_id;
      if (matchId) ids.add(matchId);
    }
  }
  return ids;
}

function compareRecentMatches(first: MatchRow, second: MatchRow) {
  return second.match_date.localeCompare(first.match_date) || second.id.localeCompare(first.id);
}
