import { type DeliveryRow, type InningsRow, type MatchRow, type PlayerRow } from "@/lib/cricket/stats";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { fetchAllPages, fetchAllPagesByIdChunks } from "@/lib/supabase/fetch-all";

export type ComparisonSquadRow = { match_id: string; player_id: string; team_side: "a" | "b"; is_captain: boolean; sort_order: number };
export type ComparisonTournamentRow = { id: string; name: string; start_date: string | null; location: string | null; status: "active" | "completed" };
export type PlayerComparisonData = {
  matches: MatchRow[];
  players: PlayerRow[];
  squads: ComparisonSquadRow[];
  innings: InningsRow[];
  deliveries: DeliveryRow[];
  tournaments: ComparisonTournamentRow[];
};

export async function loadPlayerComparisonData(): Promise<PlayerComparisonData> {
  const supabase = getSupabaseBrowserClient();
  const [matches, players, tournaments] = await Promise.all([
    fetchAllPages<MatchRow>((from, to) => supabase.from("matches").select("*").order("match_date", { ascending: false }).order("id").range(from, to)),
    fetchAllPages<PlayerRow>((from, to) => supabase.from("players").select("*").order("name").order("id").range(from, to)),
    fetchAllPages<ComparisonTournamentRow>((from, to) => supabase.from("tournaments").select("*").order("start_date", { ascending: false }).order("id").range(from, to)),
  ]);
  const matchIds = matches.map((match) => match.id);
  if (!matchIds.length) return { matches, players, tournaments, squads: [], innings: [], deliveries: [] };

  const [squads, allInnings] = await Promise.all([
    fetchAllPagesByIdChunks<ComparisonSquadRow>(matchIds, (ids, from, to) => supabase.from("match_squads").select("*").in("match_id", ids).order("match_id").order("sort_order").order("player_id").range(from, to)),
    fetchAllPagesByIdChunks<InningsRow>(matchIds, (ids, from, to) => supabase.from("innings").select("*").in("match_id", ids).order("match_id").order("innings_number").order("id").range(from, to)),
  ]);
  const innings = allInnings.filter((row) => row.innings_kind !== "super_over");
  const inningsIds = innings.map((row) => row.id);
  const deliveries = inningsIds.length
    ? await fetchAllPagesByIdChunks<DeliveryRow>(inningsIds, (ids, from, to) => supabase.from("deliveries").select("*").in("innings_id", ids).order("innings_id").order("sequence_number").order("id").range(from, to))
    : [];
  return { matches, players, tournaments, squads, innings, deliveries };
}
