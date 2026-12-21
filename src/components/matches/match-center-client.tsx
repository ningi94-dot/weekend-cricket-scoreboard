"use client";

/* eslint-disable react-hooks/set-state-in-effect */

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { FormEvent, type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from "react";
import type { ExtraType, NoBallRunsSource } from "@/lib/cricket/scoring";
import { deliveryAccessibleLabel, deliveryLabel, deliveryRuns, dismissalNeedsFielder, dismissalText, formatOvers, formatRate, getChaseInfo, scoreProgression, summarizeInnings, teamName, type DeliveryRow, type InningsRow, type MatchRow, type PlayerRow, type ScoreProgressionPoint } from "@/lib/cricket/stats";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { fetchAllPages, fetchAllPagesByIdChunks } from "@/lib/supabase/fetch-all";
import { suggestedPlayerOfMatch } from "@/lib/cricket/tournament-stats";

type SquadRow = { match_id: string; player_id: string; team_side: "a" | "b"; is_captain: boolean; sort_order: number };
type Tab = "summary" | "scorecard" | "stats" | "balls" | "info" | "record" | "corrections";
type EditableDismissal = "bowled" | "caught" | "lbw" | "run_out" | "stumped" | "hit_wicket" | "retired_hurt";
type RecordedDeliveryUpdate = { delivery: DeliveryRow; innings: InningsRow; match: MatchRow | null };

const tabs: { id: Tab; label: string }[] = [
  { id: "summary", label: "Summary" },
  { id: "scorecard", label: "Scorecard" },
  { id: "stats", label: "Stats" },
  { id: "balls", label: "Balls" },
  { id: "info", label: "Info" },
  { id: "record", label: "Record Score" },
  { id: "corrections", label: "Corrections" },
];

const comparisonColors = ["#0f9f6e", "#f59e0b", "#2563eb"];

export function MatchCenterClient({ matchId }: { matchId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const selectedTab = (searchParams.get("tab") ?? "summary") as Tab;
  const selectedScorecardSide = searchParams.get("side") === "b" ? "b" : "a";
  const [match, setMatch] = useState<MatchRow | null>(null);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [squads, setSquads] = useState<SquadRow[]>([]);
  const [innings, setInnings] = useState<InningsRow[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [isScorer, setIsScorer] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState("");

  useEffect(() => { void load(); }, [matchId]);
  useEffect(() => { fetch("/api/scorer/me").then((res) => res.json()).then((data) => setIsScorer(Boolean(data.isScorer))).catch(() => setIsScorer(false)); }, []);

  async function load() {
    try {
      const supabase = getSupabaseBrowserClient();
      const [matchResult, squadRows, inningsRows] = await Promise.all([
        supabase.from("matches").select("*").eq("id", matchId).single(),
        fetchAllPages<SquadRow>((from, to) => supabase.from("match_squads").select("*").eq("match_id", matchId).order("team_side").order("sort_order").range(from, to)),
        fetchAllPages<InningsRow>((from, to) => supabase.from("innings").select("*").eq("match_id", matchId).order("innings_number").range(from, to)),
      ]);
      if (matchResult.error) throw matchResult.error;
      const inningsIds = inningsRows.map((item) => item.id);
      let deliveryRows: DeliveryRow[] = [];
      if (inningsIds.length) {
        deliveryRows = await fetchAllPagesByIdChunks<DeliveryRow>(
          inningsIds,
          (ids, from, to) => supabase.from("deliveries").select("*").in("innings_id", ids).order("innings_id").order("sequence_number").range(from, to),
        );
      }
      const playerIds = new Set<string>();
      squadRows.forEach((row) => playerIds.add(row.player_id));
      if (matchResult.data.joker_player_id) playerIds.add(matchResult.data.joker_player_id);
      if (matchResult.data.player_of_match_id) playerIds.add(matchResult.data.player_of_match_id);
      inningsRows.forEach((row) => {
        [row.striker_id, row.non_striker_id, row.bowler_id, row.wicket_keeper_id, row.umpire_id, row.pending_dismissed_player_id, row.pending_previous_bowler_id].forEach((playerId) => {
          if (playerId) playerIds.add(playerId);
        });
      });
      deliveryRows.forEach((row) => {
        [row.striker_id, row.non_striker_id, row.bowler_id, row.dismissed_player_id, row.fielder_id, row.catch_drop_fielder_id].forEach((playerId) => {
          if (playerId) playerIds.add(playerId);
        });
      });
      const participantIds = [...playerIds];
      const playerRows = participantIds.length
        ? await fetchAllPagesByIdChunks<PlayerRow>(
          participantIds,
          (ids, from, to) => supabase.from("players").select("*").in("id", ids).order("name").order("id").range(from, to),
        )
        : [];
      setMatch(matchResult.data);
      setPlayers(playerRows);
      setSquads(squadRows);
      setInnings(inningsRows);
      setDeliveries(deliveryRows);
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to load match center.");
    } finally {
      setIsLoading(false);
    }
  }

  function applyRecordedDelivery(update: RecordedDeliveryUpdate) {
    setDeliveries((current) => current.some((delivery) => delivery.id === update.delivery.id) ? current : [...current, update.delivery]);
    applyInningsUpdate(update.innings);
    if (update.match) setMatch(update.match);
  }

  function applyInningsUpdate(updatedInnings: InningsRow) {
    setInnings((current) => current.map((inningsRow) => inningsRow.id === updatedInnings.id ? updatedInnings : inningsRow));
  }

  const deliveriesByInnings = useMemo(() => {
    const grouped = new Map<string, DeliveryRow[]>();
    deliveries.forEach((delivery) => {
      const rows = grouped.get(delivery.innings_id);
      if (rows) rows.push(delivery);
      else grouped.set(delivery.innings_id, [delivery]);
    });
    return grouped;
  }, [deliveries]);
  const summaries = useMemo(() => innings.map((item) => summarizeInnings(item, deliveriesByInnings.get(item.id) ?? [], players)), [innings, deliveriesByInnings, players]);
  const current = summaries.find((summary) => summary.innings.status === "in_progress") ?? summaries.at(-1) ?? null;
  const correctionsReady = match ? isCorrectionsReady(match, summaries) : false;
  const visibleTabs = tabs.filter((tab) => tab.id !== "corrections" || correctionsReady);

  function setTab(tab: Tab) {
    router.push(`/matches/${matchId}?tab=${tab}`);
  }

  if (isLoading) return <p className="text-sm text-[var(--muted)]">Loading match center...</p>;
  if (!match) return <p className="rounded-lg bg-red-50 p-4 text-sm text-red-700">{message || "Match not found."}</p>;

  return (
    <section className={selectedTab === "record" ? "space-y-2" : "space-y-4"}>
      <div className="flex items-center justify-between gap-2">
        <Link href="/matches" className="text-sm font-bold text-[var(--brand)]">Back</Link>
        <div className="flex items-center gap-2">
          {isScorer && selectedTab !== "record" && <button type="button" onClick={() => setTab("record")} className="min-h-9 rounded-lg bg-[var(--brand)] px-3 text-sm font-black text-white">Score</button>}
          <button type="button" onClick={() => void load()} className="min-h-9 rounded-lg border border-[var(--line)] bg-white px-3 text-sm font-bold text-[var(--brand)]">Refresh</button>
        </div>
      </div>
      {message && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}

      <div className="flex gap-2 overflow-x-auto border-b border-[var(--line)] pb-2">
        {visibleTabs.map((tab) => (
          <button key={tab.id} onClick={() => setTab(tab.id)} className={`min-h-10 shrink-0 rounded-lg px-3 text-sm font-bold ${selectedTab === tab.id ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>
            {tab.label}
          </button>
        ))}
      </div>

      {selectedTab === "summary" && <SummaryTab match={match} current={current} summaries={summaries} players={players} />}
      {selectedTab === "scorecard" && <ScorecardTab match={match} summaries={summaries} initialSide={selectedScorecardSide} />}
      {selectedTab === "stats" && <StatsTab summaries={summaries} />}
      {selectedTab === "balls" && <BallsTab match={match} summaries={summaries} players={players} />}
      {selectedTab === "info" && <InfoTab match={match} squads={squads} players={players} summaries={summaries} onChanged={load} />}
      {selectedTab === "record" && <RecordScoreTab match={match} players={players} squads={squads} summaries={summaries} innings={innings} onChanged={load} onDeliveryRecorded={applyRecordedDelivery} onInningsUpdated={applyInningsUpdate} />}
      {selectedTab === "corrections" && <CorrectionsTab match={match} players={players} squads={squads} summaries={summaries} onChanged={load} correctionsReady={correctionsReady} />}
    </section>
  );
}

function SummaryTab({ match, current, summaries, players }: { match: MatchRow; current: ReturnType<typeof summarizeInnings> | null; summaries: ReturnType<typeof summarizeInnings>[]; players: PlayerRow[] }) {
  if (!current) return <EmptyPanel title="No score yet" text="Start the match from Record Score to create the first innings." />;
  const target = current.innings.target_runs;
  const required = target ? Math.max(0, target - current.runs) : null;
  const chase = getChaseInfo(match, current);
  const playerOfMatch = match.player_of_match_id ? players.find((player) => player.id === match.player_of_match_id) : null;
  return (
    <div className="space-y-4">
      <section className="rounded-lg bg-[var(--brand-dark)] p-5 text-white">
        <p className="text-center text-sm font-bold text-amber-200">{teamName(match, current.innings.batting_team_side)}</p>
        <p className="mt-1 text-center text-xs text-emerald-50">{inningsLabel(current.innings)}</p>
        <p className="mt-2 text-center text-5xl font-black">{current.runs}-{current.wickets}</p>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-sm">
          <MiniMetric label="Overs" value={`${current.overs}/${formatOvers(current.innings.max_legal_balls ?? match.overs_per_innings * 6)}`} />
          <MiniMetric label="CRR" value={formatRate(current.runRate)} />
          <MiniMetric label="Extras" value={current.extras.total} />
        </div>
        {target && <p className="mt-4 text-center text-sm font-bold">Target {target} - Need {required} runs</p>}
        {chase && <ChasePanel chase={chase} compact />}
        {match.status === "completed" && match.winner && <p className="mt-4 rounded-lg bg-white/10 p-3 text-center text-sm font-bold">Result: {match.winner === "Tie" ? "Match tied" : `${match.winner} won`}</p>}
        {playerOfMatch && <p className="mt-2 text-center text-sm font-bold text-amber-200">Man of the match: {playerOfMatch.name}</p>}
      </section>
      <TeamComparison match={match} summaries={summaries} />
      <FigureTable title="Batting" columns={["Batter", "R", "B", "4s", "6s", "SR"]} rows={current.batters.map((batter) => [batter.dismissed ? batter.name : `${batter.name} *`, batter.runs, batter.balls, batter.fours, batter.sixes, formatRate(batter.strikeRate)])} />
      <FigureTable title="Bowling" columns={["Bowler", "O", "M", "R", "W", "Econ"]} rows={current.bowlers.map((bowler) => [bowler.name, formatOvers(bowler.legalBalls), bowler.maidens, bowler.runs, bowler.wickets, formatRate(bowler.economy)])} />
      <OverBreakdown overs={current.oversBreakdown} />
    </div>
  );
}

function ScorecardTab({ match, summaries, initialSide }: { match: MatchRow; summaries: ReturnType<typeof summarizeInnings>[]; initialSide: "a" | "b" }) {
  const router = useRouter();
  const [side, setSide] = useState<"a" | "b">(initialSide);
  const summary = summaries.find((item) => item.innings.batting_team_side === side && item.innings.innings_kind !== "super_over");
  const superOvers = summaries.filter((item) => item.innings.batting_team_side === side && item.innings.innings_kind === "super_over");
  useEffect(() => { setSide(initialSide); }, [initialSide]);
  function chooseSide(nextSide: "a" | "b") {
    setSide(nextSide);
    router.push(`/matches/${match.id}?tab=scorecard&side=${nextSide}`);
  }
  return (
    <div className="space-y-4">
      {!match.counts_toward_career_stats && <p className="inline-flex rounded-full bg-amber-100 px-3 py-1 text-xs font-bold text-amber-900">Exhibition - excluded from career statistics</p>}
      <div className="grid grid-cols-2 gap-2">
        {(["a", "b"] as const).map((item) => <button key={item} onClick={() => chooseSide(item)} className={`min-h-10 rounded-lg text-sm font-bold ${side === item ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>{teamName(match, item)}</button>)}
      </div>
      {!summary ? <EmptyPanel title="Innings not started" text="This team's innings has not been recorded yet." /> : (
        <>
          <FigureTable title="Batting scorecard" columns={["Batter", "Dismissal", "R", "B", "4s", "6s", "SR"]} rows={summary.batters.map((batter) => [batter.name, batter.dismissalText, batter.runs, batter.balls, batter.fours, batter.sixes, formatRate(batter.strikeRate)])} />
          <div className="rounded-lg bg-white p-4 text-sm">
            <p><strong>Extras:</strong> {summary.extras.total} (wd {summary.extras.wides}, nb {summary.extras.noBalls}, b {summary.extras.byes}, lb {summary.extras.legByes})</p>
            <p className="mt-1"><strong>Total:</strong> {summary.runs}-{summary.wickets}{summary.innings.is_declared ? " declared" : ""} in {summary.overs} overs - RR {formatRate(summary.runRate)}</p>
          </div>
          <FigureTable title="Bowling figures" columns={["Bowler", "O", "M", "R", "W", "Wd", "Nb", "Econ"]} rows={summary.bowlers.map((bowler) => [bowler.name, formatOvers(bowler.legalBalls), bowler.maidens, bowler.runs, bowler.wickets, bowler.wideRuns, bowler.noBallRuns, formatRate(bowler.economy)])} />
          <ListPanel title="Fall of wickets" items={summary.fallOfWickets} empty="No wickets have fallen." />
          <ListPanel title="Partnerships" items={summary.partnerships} empty="No partnership data yet." />
        </>
      )}
      {superOvers.map((superOver) => (
        <section key={superOver.innings.id} className="space-y-3 rounded-lg border border-violet-200 bg-violet-50 p-4">
          <div><p className="text-xs font-bold uppercase tracking-[0.14em] text-violet-700">Super Over {superOver.innings.super_over_round}</p><p className="text-2xl font-black">{superOver.runs}-{superOver.wickets} ({superOver.overs})</p></div>
          <FigureTable title="Batting" columns={["Batter", "R", "B", "4s", "6s", "SR"]} rows={superOver.batters.map((batter) => [batter.name, batter.runs, batter.balls, batter.fours, batter.sixes, formatRate(batter.strikeRate)])} />
          <FigureTable title="Bowling" columns={["Bowler", "O", "R", "W", "Econ"]} rows={superOver.bowlers.map((bowler) => [bowler.name, formatOvers(bowler.legalBalls), bowler.runs, bowler.wickets, formatRate(bowler.economy)])} />
        </section>
      ))}
    </div>
  );
}

function StatsTab({ summaries }: { summaries: ReturnType<typeof summarizeInnings>[] }) {
  const batters = summaries.flatMap((summary) => summary.batters);
  const bowlers = summaries.flatMap((summary) => summary.bowlers);
  const topRuns = [...batters].sort((a, b) => b.runs - a.runs).slice(0, 5).map((batter) => `${batter.name} - ${batter.runs}`);
  const topStrike = batters.filter((batter) => batter.balls >= 5).sort((a, b) => (b.strikeRate ?? 0) - (a.strikeRate ?? 0)).slice(0, 5).map((batter) => `${batter.name} - ${formatRate(batter.strikeRate)}`);
  const wickets = [...bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs).slice(0, 5).map((bowler) => `${bowler.name} - ${bowler.wickets}/${bowler.runs}`);
  const economy = bowlers.filter((bowler) => bowler.legalBalls >= 6).sort((a, b) => (a.economy ?? 99) - (b.economy ?? 99)).slice(0, 5).map((bowler) => `${bowler.name} - ${formatRate(bowler.economy)}`);
  return <div className="grid gap-3 sm:grid-cols-2"><ListPanel title="Top run scorers" items={topRuns} empty="No batting data yet." /><ListPanel title="Highest strike rates" items={topStrike} empty="Need at least five balls faced." /><ListPanel title="Leading wicket takers" items={wickets} empty="No wickets yet." /><ListPanel title="Best economy" items={economy} empty="Need at least one over bowled." /></div>;
}

function BallsTab({ match, summaries, players }: { match: MatchRow; summaries: ReturnType<typeof summarizeInnings>[]; players: PlayerRow[] }) {
  const [selectedView, setSelectedView] = useState(summaries[0]?.innings.id ?? "comparison");
  const isComparison = selectedView === "comparison";
  const summary = summaries.find((item) => item.innings.id === selectedView) ?? summaries[0];
  const names = new Map(players.map((player) => [player.id, player.name]));
  if (!summary) return <EmptyPanel title="No balls recorded" text="Ball-by-ball detail appears here once scoring begins." />;
  return (
    <div className="space-y-4">
      <div className="flex gap-2 overflow-x-auto">
        {summaries.map((item) => <button key={item.innings.id} onClick={() => setSelectedView(item.innings.id)} className={`min-h-10 shrink-0 rounded-lg px-3 text-sm font-bold ${!isComparison && summary.innings.id === item.innings.id ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>{inningsLabel(item.innings)}</button>)}
        <button onClick={() => setSelectedView("comparison")} className={`min-h-10 shrink-0 rounded-lg px-3 text-sm font-bold ${isComparison ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>Comparison</button>
      </div>
      {isComparison ? <ScoreProgressionChart match={match} summaries={summaries.filter((item) => item.innings.innings_kind !== "super_over")} players={players} /> : summary.oversBreakdown.map((over) => (
        <section key={over.overNumber} className="rounded-lg bg-white p-4">
          <div className="mb-3 flex items-center justify-between"><h3 className="font-bold">Over {over.overNumber + 1}</h3><span className="text-sm text-[var(--muted)]">{over.runs} runs - {over.scoreAfterOver}</span></div>
          <div className="space-y-2">
            {summary.deliveries.filter((delivery) => delivery.over_number === over.overNumber).map((delivery) => (
              <div key={delivery.id} className="rounded-lg border border-[var(--line)] p-3 text-sm">
                <p className="font-bold" aria-label={deliveryAccessibleLabel(delivery, names)}>{delivery.over_number}.{delivery.ball_in_over} - {deliveryLabel(delivery)} ({deliveryRuns(delivery)} run{deliveryRuns(delivery) === 1 ? "" : "s"})</p>
                <p className="mt-1 text-[var(--muted)]">{names.get(delivery.bowler_id)} to {names.get(delivery.striker_id)}</p>
                {delivery.fielder_id && <p className="mt-1 text-[var(--muted)]">Fielder: {names.get(delivery.fielder_id)}</p>}
                {delivery.catch_dropped && <p className="mt-1 text-amber-700">Dropped catch: {names.get(delivery.catch_drop_fielder_id ?? "") ?? "Unknown fielder"}</p>}
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function InfoTab({ match, squads, players, summaries, onChanged }: { match: MatchRow; squads: SquadRow[]; players: PlayerRow[]; summaries: ReturnType<typeof summarizeInnings>[]; onChanged: () => Promise<void> }) {
  const [isScorer, setIsScorer] = useState(false);
  const [message, setMessage] = useState("");
  const [messageTone, setMessageTone] = useState<"error" | "success">("error");
  const [isEditingMatchInfo, setIsEditingMatchInfo] = useState(false);
  const [teamAName, setTeamAName] = useState(match.team_a_name);
  const [teamBName, setTeamBName] = useState(match.team_b_name);
  const [startTime, setStartTime] = useState(match.start_time?.slice(0, 5) ?? "");
  const [location, setLocation] = useState(match.location);
  const [oversPerInnings, setOversPerInnings] = useState(match.overs_per_innings);
  const [countsTowardCareerStats, setCountsTowardCareerStats] = useState(match.counts_toward_career_stats);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [declarationLength, setDeclarationLength] = useState<"same" | "full">("full");
  const [isChangingDeclaration, setIsChangingDeclaration] = useState(false);
  useEffect(() => { fetch("/api/scorer/me").then((res) => res.json()).then((data) => setIsScorer(Boolean(data.isScorer))).catch(() => setIsScorer(false)); }, []);
  useEffect(() => {
    setTeamAName(match.team_a_name);
    setTeamBName(match.team_b_name);
    setStartTime(match.start_time?.slice(0, 5) ?? "");
    setLocation(match.location);
    setOversPerInnings(match.overs_per_innings);
    setCountsTowardCareerStats(match.counts_toward_career_stats);
  }, [match.team_a_name, match.team_b_name, match.start_time, match.location, match.overs_per_innings, match.counts_toward_career_stats]);
  const names = new Map(players.map((player) => [player.id, player.name]));
  const firstInnings = summaries.find((summary) => summary.innings.innings_kind !== "super_over" && summary.innings.innings_number === 1) ?? null;
  const secondInningsStarted = summaries.some((summary) => summary.innings.innings_kind !== "super_over" && summary.innings.innings_number === 2);
  const matchInfoEditable = match.status !== "completed";
  function cancelMatchInfoEdit() {
    setTeamAName(match.team_a_name);
    setTeamBName(match.team_b_name);
    setStartTime(match.start_time?.slice(0, 5) ?? "");
    setLocation(match.location);
    setOversPerInnings(match.overs_per_innings);
    setIsEditingMatchInfo(false);
  }
  async function saveMatchSettings() {
    setIsSavingSettings(true);
    const response = await fetch(`/api/matches/${match.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ teamAName, teamBName, startTime: startTime || null, location, oversPerInnings }) });
    const body = await response.json().catch(() => null);
    setIsSavingSettings(false);
    if (!response.ok) {
      setMessageTone("error");
      setMessage(body?.message ?? "Unable to save match settings.");
      return;
    }
    setMessageTone("success");
    setMessage("Match info updated.");
    setIsEditingMatchInfo(false);
    await onChanged();
  }
  async function saveCareerStatsSetting() {
    if (match.status === "completed" && !window.confirm("Update whether this completed match counts toward career statistics? No scorecard or ball data will be changed.")) return;
    setIsSavingSettings(true);
    const response = await fetch(`/api/matches/${match.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ countsTowardCareerStats }) });
    const body = await response.json().catch(() => null);
    setIsSavingSettings(false);
    if (!response.ok) {
      setMessageTone("error");
      setMessage(body?.message ?? "Unable to update career statistics eligibility.");
      return;
    }
    setMessageTone("success");
    setMessage(countsTowardCareerStats ? "This match now counts toward career statistics." : "This match is now excluded from career statistics.");
    await onChanged();
  }
  async function deleteMatch() {
    const warning = match.status === "live" ? "This is a live match. Type OK in the next confirmation to delete it." : "Delete this match and its score data?";
    if (!window.confirm(warning)) return;
    const response = await fetch(`/api/matches/${match.id}`, { method: "DELETE", body: JSON.stringify({ confirmLive: match.status === "live" }) });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      setMessageTone("error");
      setMessage(body?.message ?? "Unable to delete match.");
      return;
    }
    window.location.href = "/matches";
  }
  async function declareInnings() {
    if (!firstInnings) return;
    const secondInningsOvers = declarationLength === "same" ? firstInnings.overs : `${match.overs_per_innings}.0`;
    if (!window.confirm(`Declare at ${firstInnings.runs}-${firstInnings.wickets} after ${firstInnings.overs} overs? The chase will be limited to ${secondInningsOvers} overs.`)) return;
    setIsChangingDeclaration(true);
    const response = await fetch(`/api/matches/${match.id}/declare`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ secondInningsLength: declarationLength }) });
    const body = await response.json().catch(() => null);
    setIsChangingDeclaration(false);
    if (!response.ok) {
      setMessageTone("error");
      setMessage(body?.message ?? "Unable to declare the innings.");
      return;
    }
    setMessageTone("success");
    setMessage("Innings declared.");
    await onChanged();
  }
  async function reopenDeclaredInnings() {
    if (!window.confirm("Reopen the declared first innings? Scoring can continue from the existing total.")) return;
    setIsChangingDeclaration(true);
    const response = await fetch(`/api/matches/${match.id}/declare`, { method: "DELETE" });
    const body = await response.json().catch(() => null);
    setIsChangingDeclaration(false);
    if (!response.ok) {
      setMessageTone("error");
      setMessage(body?.message ?? "Unable to reopen the innings.");
      return;
    }
    setMessageTone("success");
    setMessage("First innings reopened.");
    await onChanged();
  }
  return (
    <div className="space-y-4">
      {message && <p className={`rounded-lg p-3 text-sm ${messageTone === "success" ? "bg-emerald-50 text-[var(--brand-dark)]" : "bg-red-50 text-red-700"}`}>{message}</p>}
      <section className="rounded-lg bg-white p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-bold">Match Info</h2>
            {matchInfoEditable && <p className="mt-1 text-xs text-[var(--muted)]">Editable until the match is completed.</p>}
          </div>
          {matchInfoEditable && (
            <button
              type="button"
              onClick={() => isEditingMatchInfo ? cancelMatchInfoEdit() : setIsEditingMatchInfo(true)}
              disabled={isSavingSettings}
              className="min-h-10 rounded-lg border border-[var(--line)] px-4 text-sm font-bold text-[var(--brand)] disabled:opacity-60"
            >
              {isEditingMatchInfo ? "Cancel" : "Edit"}
            </button>
          )}
        </div>
        {isEditingMatchInfo ? (
          <>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-semibold">Team A<input value={teamAName} onChange={(event) => setTeamAName(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal" /></label>
              <label className="block text-sm font-semibold">Team B<input value={teamBName} onChange={(event) => setTeamBName(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal" /></label>
              <label className="block text-sm font-semibold">Start time<input type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal" /></label>
              <label className="block text-sm font-semibold">Venue<input value={location} onChange={(event) => setLocation(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal" /></label>
              <label className="block text-sm font-semibold">Overs<input type="number" min={match.status === "live" ? match.overs_per_innings : 1} max="100" value={oversPerInnings} onChange={(event) => setOversPerInnings(Number(event.target.value) || 1)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal" /></label>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
              <InfoItem label="Date" value={formatDate(match.match_date)} />
              <InfoItem label="Status" value={match.status} />
              <InfoItem label="Toss" value={match.toss_winner ? `${match.toss_winner} chose ${match.toss_decision}` : "-"} />
            </dl>
            <button type="button" onClick={() => void saveMatchSettings()} disabled={isSavingSettings} className="mt-4 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white disabled:opacity-60">{isSavingSettings ? "Saving..." : "Save Match Info"}</button>
          </>
        ) : (
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <InfoItem label="Team A" value={match.team_a_name} />
            <InfoItem label="Team B" value={match.team_b_name} />
            <InfoItem label="Date" value={formatDate(match.match_date)} />
            <InfoItem label="Start" value={match.start_time?.slice(0, 5) ?? "-"} />
            <InfoItem label="Venue" value={match.location} />
            <InfoItem label="Overs" value={match.overs_per_innings} />
            <InfoItem label="Status" value={match.status} />
            <InfoItem label="Toss" value={match.toss_winner ? `${match.toss_winner} chose ${match.toss_decision}` : "-"} />
            <InfoItem label="Career stats" value={match.counts_toward_career_stats ? "Included" : "Excluded"} />
          </dl>
        )}
      </section>
      {isScorer && match.status === "live" && firstInnings && !secondInningsStarted && (
        <section className="rounded-lg border border-amber-200 bg-amber-50 p-4">
          <h2 className="font-bold">Declare first innings</h2>
          {firstInnings.innings.is_declared ? (
            <>
              <p className="mt-2 text-sm text-amber-900">Declared at {firstInnings.runs}-{firstInnings.wickets} after {firstInnings.overs} overs.</p>
              <button type="button" onClick={() => void reopenDeclaredInnings()} disabled={isChangingDeclaration} className="mt-3 min-h-11 w-full rounded-lg border border-amber-300 bg-white text-sm font-bold text-amber-900 disabled:opacity-60">{isChangingDeclaration ? "Reopening..." : "Reopen innings"}</button>
            </>
          ) : (
            <>
              <label className="mt-3 block text-sm font-semibold">Second innings length
                <select value={declarationLength} onChange={(event) => setDeclarationLength(event.target.value as "same" | "full")} className="mt-1 min-h-11 w-full rounded-lg border border-amber-200 bg-white px-3 font-normal">
                  <option value="full">Full {match.overs_per_innings} overs</option>
                  <option value="same">Same as first innings ({firstInnings.overs} overs)</option>
                </select>
              </label>
              <button type="button" onClick={() => void declareInnings()} disabled={isChangingDeclaration || firstInnings.legalBalls < 6 || firstInnings.legalBalls % 6 !== 0} className="mt-3 min-h-11 w-full rounded-lg bg-amber-600 text-sm font-bold text-white disabled:opacity-50">{isChangingDeclaration ? "Declaring..." : "Declare innings"}</button>
              {firstInnings.legalBalls % 6 !== 0 && <p className="mt-2 text-xs font-semibold text-amber-900">Declaration becomes available at the end of the current over.</p>}
            </>
          )}
        </section>
      )}
      <section className={`rounded-lg border p-4 ${match.counts_toward_career_stats ? "border-[var(--line)] bg-white" : "border-amber-200 bg-amber-50"}`}>
        <h2 className="font-bold">Career statistics</h2>
        <label className="mt-3 flex items-start gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            checked={countsTowardCareerStats}
            disabled={!isScorer || Boolean(match.tournament_id) || isSavingSettings}
            onChange={(event) => setCountsTowardCareerStats(event.target.checked)}
            className="mt-1"
          />
          <span><span className="block font-bold">Count toward player career statistics</span><span className="font-normal text-[var(--muted)]">The scorecard and every recorded delivery remain available either way.</span></span>
        </label>
        {match.tournament_id && <p className="mt-2 text-xs font-semibold text-[var(--muted)]">Tournament matches always count toward aggregate statistics.</p>}
        {isScorer && !match.tournament_id && countsTowardCareerStats !== match.counts_toward_career_stats && (
          <button type="button" onClick={() => void saveCareerStatsSetting()} disabled={isSavingSettings} className="mt-3 min-h-10 rounded-lg bg-[var(--brand)] px-4 text-sm font-bold text-white disabled:opacity-60">{isSavingSettings ? "Saving..." : "Save statistics setting"}</button>
        )}
      </section>
      <section className="rounded-lg bg-white p-4">
        <div className="flex items-center justify-between"><h2 className="font-bold">Squads</h2><Link href={`/matches/${match.id}/teams`} className="text-sm font-bold text-[var(--brand)]">Edit teams</Link></div>
        <div className="mt-3 grid grid-cols-2 gap-3">
          {(["a", "b"] as const).map((side) => <div key={side} className="rounded-lg border border-[var(--line)] p-3"><h3 className="truncate font-bold">{teamName(match, side)}</h3><ul className="mt-2 space-y-1 text-xs text-[var(--muted)] sm:text-sm">{rowsForSide(squads, match, side).map((row) => <li key={`${side}-${row.player_id}`} className="truncate">{names.get(row.player_id) ?? "Unknown"}{row.is_captain ? " (C)" : ""}{isJoker(match, row.player_id) ? " (Joker)" : ""}</li>)}</ul></div>)}
        </div>
      </section>
      {isScorer && <button onClick={() => void deleteMatch()} className="min-h-11 w-full rounded-lg border border-red-200 bg-red-50 text-sm font-bold text-red-700">Delete test/dummy match</button>}
      <button onClick={() => void onChanged()} className="min-h-10 w-full rounded-lg border border-[var(--line)] bg-white text-sm font-bold text-[var(--brand)]">Refresh match data</button>
    </div>
  );
}

function RecordScoreTab({ match, players, squads, summaries, innings, onChanged, onDeliveryRecorded, onInningsUpdated }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; summaries: ReturnType<typeof summarizeInnings>[]; innings: InningsRow[]; onChanged: () => Promise<void>; onDeliveryRecorded: (update: RecordedDeliveryUpdate) => void; onInningsUpdated: (innings: InningsRow) => void }) {
  const [isScorer, setIsScorer] = useState(false);
  const [username, setUsername] = useState("Umpire");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");
  const currentInnings = innings.find((item) => item.status === "in_progress");
  const currentSummary = summaries.find((summary) => summary.innings.id === currentInnings?.id) ?? null;
  const firstSummary = summaries.find((summary) => summary.innings.innings_kind !== "super_over" && summary.innings.innings_number === 1) ?? null;
  const secondSummary = summaries.find((summary) => summary.innings.innings_kind !== "super_over" && summary.innings.innings_number === 2) ?? null;
  const superOverSummaries = summaries.filter((summary) => summary.innings.innings_kind === "super_over");
  const latestSuperOverRound = Math.max(0, ...superOverSummaries.map((summary) => summary.innings.super_over_round ?? 0));
  const latestSuperOverInnings = superOverSummaries.filter((summary) => summary.innings.super_over_round === latestSuperOverRound);

  useEffect(() => { fetch("/api/scorer/me").then((res) => res.json()).then((data) => setIsScorer(Boolean(data.isScorer))).catch(() => setIsScorer(false)); }, []);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/scorer/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
    const body = await response.json().catch(() => null);
    if (!response.ok) setMessage(body?.message ?? "Unable to sign in.");
    else { setIsScorer(true); setPassword(""); setMessage(""); }
  }

  if (!isScorer) {
    return (
      <form onSubmit={(event) => void login(event)} className="rounded-lg bg-white p-4">
        <h2 className="text-lg font-bold">Scorer login</h2>
        <p className="mt-1 text-sm text-[var(--muted)]">Public scorecards stay open. Recording is protected for the umpire/scorer or captain password.</p>
        {message && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
        <label className="mt-4 block text-sm font-semibold">Username<input value={username} onChange={(event) => setUsername(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] px-3 font-normal" /></label>
        <label className="mt-4 block text-sm font-semibold">Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] px-3 font-normal" /></label>
        <button className="mt-5 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white">Enter scorer mode</button>
      </form>
    );
  }

  if (match.status === "completed") {
    return (
      <div className="space-y-4">
        <ResultPanel match={match} summaries={summaries} players={players} squads={squads} onChanged={onChanged} />
        <p className="rounded-lg bg-white p-4 text-sm text-[var(--muted)]">Need to fix a completed scorecard? Use the Corrections tab.</p>
      </div>
    );
  }
  if (match.status === "upcoming") return <StartMatchForm match={match} players={players} squads={squads} onChanged={onChanged} />;
  if (!currentInnings && firstSummary?.innings.status === "completed" && !secondSummary) return <StartSecondInningsForm match={match} players={players} squads={squads} firstSummary={firstSummary} onChanged={onChanged} />;
  if (!currentInnings && match.tie_break_status === "awaiting_decision") return <SuperOverDecisionForm match={match} players={players} squads={squads} onChanged={onChanged} />;
  if (!currentInnings && match.tie_break_status === "super_over" && latestSuperOverInnings.length === 1 && latestSuperOverInnings[0].innings.status === "completed") {
    return <SuperOverSetupForm action="start_chase" fixedBattingSide={oppositeSide(latestSuperOverInnings[0].innings.batting_team_side)} match={match} players={players} squads={squads} onChanged={onChanged} />;
  }
  if (!currentInnings || !currentSummary) return <EmptyPanel title="No live innings" text="This match is not currently ready for delivery recording." />;
  return <ScoringPanel match={match} players={players} squads={squads} innings={currentInnings} summary={currentSummary} onChanged={onChanged} onDeliveryRecorded={onDeliveryRecorded} onInningsUpdated={onInningsUpdated} />;
}

function CorrectionsTab({ match, players, squads, summaries, onChanged, correctionsReady }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; summaries: ReturnType<typeof summarizeInnings>[]; onChanged: () => Promise<void>; correctionsReady: boolean }) {
  const [isScorer, setIsScorer] = useState(false);
  const [username, setUsername] = useState("Umpire");
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => { fetch("/api/scorer/me").then((res) => res.json()).then((data) => setIsScorer(Boolean(data.isScorer))).catch(() => setIsScorer(false)); }, []);

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch("/api/scorer/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username, password }) });
    const body = await response.json().catch(() => null);
    if (!response.ok) setMessage(body?.message ?? "Unable to sign in.");
    else { setIsScorer(true); setPassword(""); setMessage(""); }
  }

  if (!correctionsReady) return <EmptyPanel title="Corrections open after the match" text="Use Undo during a live match. Correction tools are available once the match is completed." />;

  if (!isScorer) {
    return (
      <form onSubmit={(event) => void login(event)} className="rounded-lg bg-white p-4">
        <h2 className="text-lg font-bold">Scorer login</h2>
        <p className="mt-1 text-sm text-[var(--muted)]">Corrections are only for the umpire/scorer or captain password after the match.</p>
        {message && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
        <label className="mt-4 block text-sm font-semibold">Username<input value={username} onChange={(event) => setUsername(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] px-3 font-normal" /></label>
        <label className="mt-4 block text-sm font-semibold">Password<input type="password" value={password} onChange={(event) => setPassword(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] px-3 font-normal" /></label>
        <button className="mt-5 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white">Enter corrections mode</button>
      </form>
    );
  }

  return <CorrectionPanel match={match} players={players} squads={squads} summaries={summaries} onChanged={onChanged} />;
}

function StartMatchForm({ match, players, squads, onChanged }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; onChanged: () => Promise<void> }) {
  const teamA = rowsForSide(squads, match, "a");
  const teamB = rowsForSide(squads, match, "b");
  const savedTossWinnerSide = match.toss_winner === match.team_b_name ? "b" : match.toss_winner === match.team_a_name ? "a" : null;
  const [tossWinnerSide, setTossWinnerSide] = useState<"a" | "b">(savedTossWinnerSide ?? "a");
  const [tossDecision, setTossDecision] = useState<"bat" | "bowl">(match.toss_decision ?? "bat");
  const [isSavingToss, setIsSavingToss] = useState(false);
  const battingSide = tossDecision === "bat" ? tossWinnerSide : oppositeSide(tossWinnerSide);
  const battingPlayers = battingSide === "a" ? teamA : teamB;
  const bowlingPlayers = battingSide === "a" ? teamB : teamA;
  const [strikerId, setStrikerId] = useState("");
  const [nonStrikerId, setNonStrikerId] = useState("");
  const [bowlerId, setBowlerId] = useState("");
  const [wicketKeeperId, setWicketKeeperId] = useState("");
  const [umpireId, setUmpireId] = useState("");
  const [message, setMessage] = useState("");
  const names = new Map(players.map((player) => [player.id, player.name]));
  const allowNoNonStriker = match.single_batter_mode;

  // These dropdown defaults mirror the selected toss side and squad state.
  useEffect(() => {
    setStrikerId(battingPlayers[0]?.player_id ?? "");
    setNonStrikerId(battingPlayers[1]?.player_id ?? "");
    setBowlerId(bowlingPlayers[0]?.player_id ?? "");
    setWicketKeeperId(bowlingPlayers[1]?.player_id ?? bowlingPlayers[0]?.player_id ?? "");
    setUmpireId(battingPlayers[2]?.player_id ?? battingPlayers[0]?.player_id ?? "");
  }, [battingSide, squads.length]);

  async function saveToss() {
    setIsSavingToss(true);
    const response = await fetch(`/api/matches/${match.id}/toss`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tossWinnerSide, tossDecision }) });
    const body = await response.json().catch(() => null);
    setIsSavingToss(false);
    if (!response.ok) setMessage(body?.message ?? "Unable to save toss.");
    else {
      setMessage("Toss saved. Choose the opening players.");
      await onChanged();
    }
  }

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch(`/api/matches/${match.id}/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tossWinnerSide, tossDecision, strikerId, nonStrikerId: allowNoNonStriker ? nonStrikerId || null : nonStrikerId, bowlerId, wicketKeeperId, umpireId }) });
    const body = await response.json().catch(() => null);
    if (!response.ok) setMessage(body?.message ?? "Unable to start match.");
    else await onChanged();
  }

  return (
    <form onSubmit={(event) => void start(event)} className="space-y-4 rounded-lg bg-white p-4">
      <h2 className="text-lg font-bold">Start Match</h2>
      {message && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
      <div className="rounded-2xl border border-[var(--line)] bg-stone-50 p-4">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--brand)]">Toss popup</p>
        <h3 className="mt-1 font-bold">Who won the toss?</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold">Toss winner<select value={tossWinnerSide} onChange={(event) => setTossWinnerSide(event.target.value as "a" | "b")} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal"><option value="a">{match.team_a_name}</option><option value="b">{match.team_b_name}</option></select></label>
          <label className="block text-sm font-semibold">Elected to<select value={tossDecision} onChange={(event) => setTossDecision(event.target.value as "bat" | "bowl")} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal"><option value="bat">Bat</option><option value="bowl">Bowl</option></select></label>
        </div>
        <p className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-[var(--brand-dark)]">{teamName(match, battingSide)} will bat first.</p>
        <button type="button" onClick={() => void saveToss()} disabled={isSavingToss} className="mt-3 min-h-11 w-full rounded-lg border border-[var(--brand)] bg-white text-sm font-bold text-[var(--brand)] disabled:opacity-60">{isSavingToss ? "Saving toss..." : savedTossWinnerSide ? "Update toss before first ball" : "Save toss"}</button>
      </div>
      {savedTossWinnerSide && match.toss_decision ? (
        <>
          <PlayerSelect label="Striker" value={strikerId} rows={battingPlayers.filter((row) => row.player_id !== nonStrikerId)} names={names} onChange={setStrikerId} />
          <PlayerSelect label="Non-striker" value={nonStrikerId} rows={battingPlayers.filter((row) => row.player_id !== strikerId)} names={names} onChange={setNonStrikerId} allowEmpty={allowNoNonStriker} emptyLabel="No non-striker" />
          <PlayerSelect label="Opening bowler" value={bowlerId} rows={bowlingPlayers.filter((row) => ![strikerId, nonStrikerId].filter(Boolean).includes(row.player_id))} names={names} onChange={setBowlerId} />
          <PlayerSelect label="Wicket keeper" value={wicketKeeperId} rows={bowlingPlayers.filter((row) => ![strikerId, nonStrikerId].filter(Boolean).includes(row.player_id))} names={names} onChange={setWicketKeeperId} />
          <PlayerSelect label="Umpire" value={umpireId} rows={battingPlayers} names={names} onChange={setUmpireId} />
          <button className="min-h-12 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white">Start and record first ball</button>
        </>
      ) : (
        <p className="rounded-lg border border-dashed border-[var(--line)] p-4 text-sm text-[var(--muted)]">Save the toss first. Opening batter and bowler selection appears after that.</p>
      )}
    </form>
  );
}

function StartSecondInningsForm({ match, players, squads, firstSummary, onChanged }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; firstSummary: ReturnType<typeof summarizeInnings>; onChanged: () => Promise<void> }) {
  const battingSide = oppositeSide(firstSummary.innings.batting_team_side);
  const battingPlayers = rowsForSide(squads, match, battingSide);
  const bowlingPlayers = rowsForOppositeSide(squads, match, battingSide);
  const [strikerId, setStrikerId] = useState("");
  const [nonStrikerId, setNonStrikerId] = useState("");
  const [bowlerId, setBowlerId] = useState("");
  const [wicketKeeperId, setWicketKeeperId] = useState("");
  const [umpireId, setUmpireId] = useState("");
  const [message, setMessage] = useState("");
  const names = new Map(players.map((player) => [player.id, player.name]));
  const allowNoNonStriker = match.single_batter_mode;

  // These dropdown defaults mirror the second-innings batting/bowling sides.
  useEffect(() => {
    setStrikerId(battingPlayers[0]?.player_id ?? "");
    setNonStrikerId(battingPlayers[1]?.player_id ?? "");
    setBowlerId(bowlingPlayers[0]?.player_id ?? "");
    setWicketKeeperId(bowlingPlayers[1]?.player_id ?? bowlingPlayers[0]?.player_id ?? "");
    setUmpireId(battingPlayers[2]?.player_id ?? battingPlayers[0]?.player_id ?? "");
  }, [battingSide, squads.length]);

  async function startSecondInnings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const response = await fetch(`/api/matches/${match.id}/innings/next`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ strikerId, nonStrikerId: allowNoNonStriker ? nonStrikerId || null : nonStrikerId, bowlerId, wicketKeeperId, umpireId }) });
    const body = await response.json().catch(() => null);
    if (!response.ok) setMessage(body?.message ?? "Unable to start second innings.");
    else await onChanged();
  }

  return (
    <form onSubmit={(event) => void startSecondInnings(event)} className="space-y-4 rounded-lg bg-white p-4">
      <h2 className="text-lg font-bold">Start Second Innings</h2>
      <p className="rounded-lg bg-amber-50 p-3 text-sm font-semibold text-amber-900">{teamName(match, battingSide)} need {firstSummary.runs + 1} to win in {formatOvers(match.regulation_second_innings_max_legal_balls ?? match.overs_per_innings * 6)} overs.</p>
      {message && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
      <PlayerSelect label="Striker" value={strikerId} rows={battingPlayers.filter((row) => row.player_id !== nonStrikerId)} names={names} onChange={setStrikerId} />
      <PlayerSelect label="Non-striker" value={nonStrikerId} rows={battingPlayers.filter((row) => row.player_id !== strikerId)} names={names} onChange={setNonStrikerId} allowEmpty={allowNoNonStriker} emptyLabel="No non-striker" />
      <PlayerSelect label="Opening bowler" value={bowlerId} rows={bowlingPlayers.filter((row) => ![strikerId, nonStrikerId].filter(Boolean).includes(row.player_id))} names={names} onChange={setBowlerId} />
      <PlayerSelect label="Wicket keeper" value={wicketKeeperId} rows={bowlingPlayers.filter((row) => ![strikerId, nonStrikerId].filter(Boolean).includes(row.player_id))} names={names} onChange={setWicketKeeperId} />
      <PlayerSelect label="Umpire" value={umpireId} rows={battingPlayers} names={names} onChange={setUmpireId} />
      <button className="min-h-12 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white">Start chase</button>
    </form>
  );
}

function SuperOverDecisionForm({ match, players, squads, onChanged }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; onChanged: () => Promise<void> }) {
  const [message, setMessage] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  async function recordTie() {
    if (!window.confirm("Record this match as a tie instead of playing a Super Over?")) return;
    setIsSaving(true);
    const response = await fetch(`/api/matches/${match.id}/super-over`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "record_tie" }) });
    const body = await response.json().catch(() => null);
    setIsSaving(false);
    if (!response.ok) setMessage(body?.message ?? "Unable to record the tie.");
    else await onChanged();
  }
  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-amber-200 bg-amber-50 p-4">
        <h2 className="text-lg font-black">Scores are tied</h2>
        <p className="mt-1 text-sm text-amber-900">Choose whether to record a tie or play a Super Over.</p>
        {message && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
        <button type="button" onClick={() => void recordTie()} disabled={isSaving} className="mt-3 min-h-11 w-full rounded-lg border border-amber-300 bg-white text-sm font-bold text-amber-900 disabled:opacity-60">{isSaving ? "Saving..." : "Record as tie"}</button>
      </section>
      <SuperOverSetupForm action="start_round" match={match} players={players} squads={squads} onChanged={onChanged} />
    </div>
  );
}

function SuperOverSetupForm({ action, fixedBattingSide, match, players, squads, onChanged }: { action: "start_round" | "start_chase"; fixedBattingSide?: "a" | "b"; match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; onChanged: () => Promise<void> }) {
  const [battingSide, setBattingSide] = useState<"a" | "b">(fixedBattingSide ?? "a");
  const selectedBattingSide = fixedBattingSide ?? battingSide;
  const battingRows = useMemo(() => rowsForSide(squads, match, selectedBattingSide), [squads, match, selectedBattingSide]);
  const bowlingRows = useMemo(() => rowsForSide(squads, match, oppositeSide(selectedBattingSide)), [squads, match, selectedBattingSide]);
  const names = new Map(players.map((player) => [player.id, player.name]));
  const [strikerId, setStrikerId] = useState("");
  const [nonStrikerId, setNonStrikerId] = useState("");
  const [bowlerId, setBowlerId] = useState("");
  const [wicketKeeperId, setWicketKeeperId] = useState("");
  const [umpireId, setUmpireId] = useState("");
  const [message, setMessage] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const allowNoNonStriker = Boolean(match.single_batter_mode);

  useEffect(() => {
    setStrikerId(battingRows[0]?.player_id ?? "");
    setNonStrikerId(battingRows[1]?.player_id ?? "");
    setBowlerId(bowlingRows[0]?.player_id ?? "");
    setWicketKeeperId(bowlingRows[1]?.player_id ?? bowlingRows[0]?.player_id ?? "");
    setUmpireId(battingRows[2]?.player_id ?? battingRows[0]?.player_id ?? "");
  }, [battingRows, bowlingRows]);

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    const response = await fetch(`/api/matches/${match.id}/super-over`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, battingSide: selectedBattingSide, strikerId, nonStrikerId: allowNoNonStriker ? nonStrikerId || null : nonStrikerId, bowlerId, wicketKeeperId, umpireId }),
    });
    const body = await response.json().catch(() => null);
    setIsSaving(false);
    if (!response.ok) setMessage(body?.message ?? "Unable to start the Super Over.");
    else await onChanged();
  }

  return (
    <form onSubmit={(event) => void start(event)} className="space-y-4 rounded-lg bg-white p-4">
      <h2 className="text-lg font-black">{action === "start_round" ? "Start Super Over" : "Start Super Over chase"}</h2>
      <p className="rounded-lg bg-violet-50 p-3 text-sm font-semibold text-violet-900">One over per team. The innings ends after six legal balls or two wickets.</p>
      {message && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
      {action === "start_round" ? (
        <label className="block text-sm font-semibold">Team batting first<select value={battingSide} onChange={(event) => setBattingSide(event.target.value as "a" | "b")} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal"><option value="a">{match.team_a_name}</option><option value="b">{match.team_b_name}</option></select></label>
      ) : <p className="text-sm font-bold">{teamName(match, selectedBattingSide)} batting</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <PlayerSelect label="Striker" value={strikerId} rows={battingRows.filter((row) => row.player_id !== nonStrikerId)} names={names} onChange={setStrikerId} />
        <PlayerSelect label="Non-striker" value={nonStrikerId} rows={battingRows.filter((row) => row.player_id !== strikerId)} names={names} onChange={setNonStrikerId} allowEmpty={allowNoNonStriker} emptyLabel="No non-striker" />
        <PlayerSelect label="Bowler" value={bowlerId} rows={bowlingRows} names={names} onChange={setBowlerId} />
        <PlayerSelect label="Wicket keeper" value={wicketKeeperId} rows={bowlingRows} names={names} onChange={setWicketKeeperId} />
        <PlayerSelect label="Umpire" value={umpireId} rows={battingRows} names={names} onChange={setUmpireId} />
      </div>
      <button disabled={isSaving} className="min-h-12 w-full rounded-lg bg-violet-700 text-sm font-bold text-white disabled:opacity-60">{isSaving ? "Starting..." : action === "start_round" ? "Start Super Over" : "Start chase"}</button>
    </form>
  );
}

function ResultPanel({ match, summaries, players, squads, onChanged }: { match: MatchRow; summaries: ReturnType<typeof summarizeInnings>[]; players: PlayerRow[]; squads: SquadRow[]; onChanged: () => Promise<void> }) {
  const first = summaries.find((summary) => summary.innings.innings_kind !== "super_over" && summary.innings.innings_number === 1);
  const second = summaries.find((summary) => summary.innings.innings_kind !== "super_over" && summary.innings.innings_number === 2);
  const superOvers = summaries.filter((summary) => summary.innings.innings_kind === "super_over");
  const suggestedAward = suggestedPlayerOfMatch(match, summaries);
  const [playerOfMatchId, setPlayerOfMatchId] = useState(match.player_of_match_id ?? suggestedAward?.playerId ?? "");
  const [isSavingAward, setIsSavingAward] = useState(false);
  const [awardMessage, setAwardMessage] = useState("");
  const names = new Map(players.map((player) => [player.id, player.name]));
  const participantIds = [...new Set([...squads.map((row) => row.player_id), ...(match.joker_player_id ? [match.joker_player_id] : [])])];
  useEffect(() => { setPlayerOfMatchId(match.player_of_match_id ?? suggestedAward?.playerId ?? ""); }, [match.player_of_match_id, suggestedAward?.playerId]);

  async function savePlayerOfMatch() {
    setIsSavingAward(true);
    setAwardMessage("");
    const response = await fetch(`/api/matches/${match.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ playerOfMatchId: playerOfMatchId || null }),
    });
    const body = await response.json().catch(() => null);
    setIsSavingAward(false);
    if (!response.ok) {
      setAwardMessage(body?.message ?? "Unable to save the man of the match.");
      return;
    }
    setAwardMessage(playerOfMatchId ? "Man of the match saved." : "Man of the match cleared.");
    await onChanged();
  }

  return (
    <section className="rounded-lg bg-white p-5 text-center shadow-sm">
      <p className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--brand)]">Match result</p>
      <h2 className="mt-2 text-2xl font-black">{match.winner === "Tie" ? "Match tied" : `${match.winner ?? "Result"} won${match.result_method === "super_over" ? " after Super Over" : ""}`}</h2>
      <div className="mt-5 grid gap-3 text-sm sm:grid-cols-2">
        {first && <div className="rounded-lg bg-stone-50 p-3"><p className="font-bold">{teamName(match, first.innings.batting_team_side)}</p><p>{first.runs}-{first.wickets}{first.innings.is_declared ? " dec" : ""} ({first.overs})</p></div>}
        {second && <div className="rounded-lg bg-stone-50 p-3"><p className="font-bold">{teamName(match, second.innings.batting_team_side)}</p><p>{second.runs}-{second.wickets} ({second.overs})</p></div>}
      </div>
      {superOvers.length > 0 && <div className="mt-4 border-t border-[var(--line)] pt-4"><p className="text-xs font-bold uppercase tracking-[0.14em] text-violet-700">Super Over</p><div className="mt-2 grid gap-2 sm:grid-cols-2">{superOvers.map((summary) => <div key={summary.innings.id} className="rounded-lg bg-violet-50 p-3"><p className="font-bold">Round {summary.innings.super_over_round}: {teamName(match, summary.innings.batting_team_side)}</p><p>{summary.runs}-{summary.wickets} ({summary.overs})</p></div>)}</div></div>}
      <div className="mt-5 border-t border-[var(--line)] pt-4 text-left">
        <label className="block text-sm font-bold">Man of the match
          <select value={playerOfMatchId} onChange={(event) => { setPlayerOfMatchId(event.target.value); setAwardMessage(""); }} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">
            <option value="">Not selected</option>
            {participantIds.map((playerId) => <option key={playerId} value={playerId}>{names.get(playerId) ?? "Unknown player"}{playerId === match.joker_player_id ? " (Joker)" : ""}</option>)}
          </select>
        </label>
        {awardMessage && <p className={`mt-2 text-sm font-semibold ${awardMessage.startsWith("Unable") || awardMessage.startsWith("Choose") ? "text-red-700" : "text-[var(--brand-dark)]"}`}>{awardMessage}</p>}
        <button type="button" onClick={() => void savePlayerOfMatch()} disabled={isSavingAward} className="mt-3 min-h-11 w-full rounded-lg bg-[var(--brand)] px-4 text-sm font-black text-white disabled:opacity-60">{isSavingAward ? "Saving..." : "Save award"}</button>
      </div>
    </section>
  );
}

function ScoringPanel({ match, players, squads, innings, summary, onChanged, onDeliveryRecorded, onInningsUpdated }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; innings: InningsRow; summary: ReturnType<typeof summarizeInnings>; onChanged: () => Promise<void>; onDeliveryRecorded: (update: RecordedDeliveryUpdate) => void; onInningsUpdated: (innings: InningsRow) => void }) {
  const names = new Map(players.map((player) => [player.id, player.name]));
  const allowNoNonStriker = match.single_batter_mode;
  const battingRows = useMemo(() => rowsForSide(squads, match, innings.batting_team_side), [squads, match, innings.batting_team_side]);
  const bowlingRows = useMemo(() => rowsForOppositeSide(squads, match, innings.batting_team_side), [squads, match, innings.batting_team_side]);
  const dismissedIds = useMemo(() => new Set(summary.batters.filter((batter) => batter.dismissed).map((batter) => batter.playerId)), [summary.batters]);
  const availableBattingRows = useMemo(() => battingRows.filter((row) => !dismissedIds.has(row.player_id)), [battingRows, dismissedIds]);
  const [strikerId, setStrikerId] = useState(innings.striker_id ?? "");
  const [nonStrikerId, setNonStrikerId] = useState(innings.non_striker_id ?? "");
  const [bowlerId, setBowlerId] = useState(innings.bowler_id ?? "");
  const [extraType, setExtraType] = useState<ExtraType>("");
  const [noBallRunsSource, setNoBallRunsSource] = useState<NoBallRunsSource>("bat");
  const [wicket, setWicket] = useState(false);
  const [dismissal, setDismissal] = useState("bowled");
  const [dismissedPlayerId, setDismissedPlayerId] = useState(strikerId);
  const [fielderId, setFielderId] = useState("");
  const [catchDropped, setCatchDropped] = useState(false);
  const [catchDropFielderId, setCatchDropFielderId] = useState("");
  const [wicketKeeperId, setWicketKeeperId] = useState(innings.wicket_keeper_id ?? "");
  const [umpireId, setUmpireId] = useState(innings.umpire_id ?? "");
  const [showRoleEditor, setShowRoleEditor] = useState(false);
  const [message, setMessage] = useState("");
  const [selectedRun, setSelectedRun] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const chase = getChaseInfo(match, summary);

  // The scorer controls must resync after server-side pending-action updates.
  useEffect(() => {
    const nextStriker = innings.pending_action === "incoming_batter" ? innings.striker_id ?? "" : innings.striker_id && !dismissedIds.has(innings.striker_id) ? innings.striker_id : availableBattingRows[0]?.player_id ?? "";
    const nextNonStriker = innings.pending_action === "incoming_batter" ? innings.non_striker_id ?? "" : innings.non_striker_id && !dismissedIds.has(innings.non_striker_id) ? innings.non_striker_id : allowNoNonStriker ? "" : availableBattingRows.find((row) => row.player_id !== nextStriker)?.player_id ?? "";
    setStrikerId(nextStriker);
    setNonStrikerId(nextNonStriker);
    setBowlerId(innings.bowler_id ?? "");
    setWicketKeeperId(innings.wicket_keeper_id ?? "");
    setUmpireId(innings.umpire_id ?? "");
    setDismissedPlayerId(nextStriker);
    setFielderId(bowlingRows[0]?.player_id ?? "");
    setCatchDropFielderId(bowlingRows[0]?.player_id ?? "");
  }, [innings.id, innings.striker_id, innings.non_striker_id, innings.bowler_id, dismissedIds, availableBattingRows, bowlingRows, allowNoNonStriker]);

  async function record(runs: number) {
    if (isSubmitting || innings.pending_action) return;
    setSelectedRun(runs);
    setIsSubmitting(true);
    const isFieldingExtra = extraType === "bye" || extraType === "leg_bye";
    const response = await fetch(`/api/matches/${match.id}/record`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ batterRuns: !extraType || extraType === "no_ball" ? runs : 0, extraType: extraType || undefined, extraRuns: extraType === "wide" ? runs + 1 : isFieldingExtra ? runs : extraType === "no_ball" ? 1 : 0, noBallRunsSource: extraType === "no_ball" ? noBallRunsSource : undefined, isWicket: wicket, dismissal, dismissedPlayerId, fielderId: dismissalNeedsFielder(dismissal) ? fielderId : undefined, catchDropped, catchDropFielderId: catchDropped ? catchDropFielderId : undefined, strikerId, nonStrikerId: allowNoNonStriker ? nonStrikerId || null : nonStrikerId, bowlerId }) });
    const body = await response.json().catch(() => null) as ({ delivery?: DeliveryRow; innings?: InningsRow; match?: MatchRow | null; message?: string; matchComplete?: boolean; inningsComplete?: boolean; winner?: string | null; tieDecisionRequired?: boolean; noNonStrikerWarning?: boolean; pendingAction?: "incoming_batter" | "next_bowler" | null } | null);
    if (!response.ok) {
      setMessage(body?.message ?? "Unable to record delivery.");
      setSelectedRun(null);
      setIsSubmitting(false);
    }
    else {
      setExtraType("");
      setNoBallRunsSource("bat");
      setWicket(false);
      setFielderId(bowlingRows[0]?.player_id ?? "");
      setCatchDropped(false);
      setCatchDropFielderId(bowlingRows[0]?.player_id ?? "");
      setMessage(body?.matchComplete ? `Match complete. ${body.winner === "Tie" ? "Match tied." : `${body.winner} won.`}` : body?.tieDecisionRequired ? "Scores tied. Choose a tie or Super Over." : body?.inningsComplete ? "Delivery saved. Innings complete." : body?.noNonStrikerWarning ? "Only one legal batter remains. Non-striker is blank, so strike will not rotate." : body?.pendingAction === "incoming_batter" ? dismissal === "run_out" ? "Run out saved. Choose the incoming batter and their end." : "Wicket saved. Choose the incoming batter." : body?.pendingAction === "next_bowler" ? "Over complete. Choose the next bowler." : "Delivery saved.");
      if (body?.inningsComplete || body?.matchComplete) {
        await onChanged();
      } else if (body?.delivery && body.innings) {
        onDeliveryRecorded({ delivery: body.delivery, innings: body.innings, match: body.match ?? null });
        setStrikerId(body.innings.striker_id ?? "");
        setNonStrikerId(body.innings.non_striker_id ?? "");
        setBowlerId(body.innings.bowler_id ?? "");
      } else {
        await onChanged();
      }
      window.setTimeout(() => setSelectedRun(null), 500);
      setIsSubmitting(false);
    }
  }

  async function undo() {
    if (!window.confirm("Undo the latest delivery?")) return;
    const response = await fetch(`/api/matches/${match.id}/undo`, { method: "POST" });
    const body = await response.json().catch(() => null);
    if (!response.ok) setMessage(body?.message ?? "Unable to undo delivery.");
    else { setMessage("Latest delivery undone."); await onChanged(); }
  }

  async function saveRoles() {
    const response = await fetch(`/api/matches/${match.id}/roles`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wicketKeeperId, umpireId }) });
    const body = await response.json().catch(() => null);
    if (!response.ok) setMessage(body?.message ?? "Unable to save keeper/umpire.");
    else {
      setMessage("Keeper and umpire updated.");
      setShowRoleEditor(false);
      await onChanged();
    }
  }

  function changeStriker(nextValue: string) {
    if (nextValue && nextValue === nonStrikerId) {
      setStrikerId(nonStrikerId);
      setNonStrikerId(strikerId);
      if (wicket && dismissedPlayerId === strikerId) setDismissedPlayerId(nonStrikerId);
      return;
    }
    setStrikerId(nextValue);
    if (wicket && (!dismissedPlayerId || dismissedPlayerId === strikerId)) setDismissedPlayerId(nextValue);
  }

  function changeNonStriker(nextValue: string) {
    if (nextValue && nextValue === strikerId) {
      if (!nonStrikerId) return;
      setNonStrikerId(strikerId);
      setStrikerId(nonStrikerId);
      if (wicket && dismissedPlayerId === strikerId) setDismissedPlayerId(nonStrikerId || strikerId);
      return;
    }
    setNonStrikerId(nextValue);
    if (wicket && dismissedPlayerId && dismissedPlayerId !== strikerId && dismissedPlayerId !== nextValue) setDismissedPlayerId(strikerId);
  }

  function swapBatters() {
    if (!strikerId || !nonStrikerId || innings.pending_action) return;
    setStrikerId(nonStrikerId);
    setNonStrikerId(strikerId);
  }

  function toggleExtraType(type: ExtraType) {
    setExtraType(extraType === type ? "" : type);
    if (type === "no_ball") setNoBallRunsSource("bat");
  }

  return (
    <div className="space-y-2">
      {message && <p className="rounded-lg bg-emerald-50 p-3 text-sm text-[var(--brand-dark)]">{message}</p>}
      {innings.pending_action && <ParticipantModal match={match} innings={innings} summary={summary} players={players} battingRows={availableBattingRows} bowlingRows={bowlingRows} names={names} onChanged={onChanged} onInningsUpdated={onInningsUpdated} onMessage={setMessage} />}
      <section className="rounded-lg bg-[var(--brand-dark)] p-3 text-white">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold text-amber-200">{teamName(match, innings.batting_team_side)}, {inningsLabel(innings)}</p>
            <p className="mt-1 text-4xl font-black leading-none">{summary.runs}-{summary.wickets}</p>
          </div>
          <div className="shrink-0 text-right text-emerald-50">
            <p className="text-xl font-black leading-tight">Ov {summary.overs}/{formatOvers(innings.max_legal_balls ?? match.overs_per_innings * 6)}</p>
            <p className="text-base font-black leading-tight">CRR {formatRate(summary.runRate)}</p>
          </div>
        </div>
        {chase && <ChasePanel chase={chase} compact />}
        <CompactCurrentOver innings={innings} summary={summary} names={names} />
        {dismissedIds.size > 0 && <p className="mt-2 text-xs text-emerald-50">Out: {summary.batters.filter((batter) => batter.dismissed).map((batter) => batter.name).join(", ")}</p>}
      </section>
      <section className="rounded-lg bg-white p-3">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
          <PlayerSelect label="Striker" value={strikerId} rows={availableBattingRows} names={names} onChange={changeStriker} disabled={Boolean(innings.pending_action)} />
          <button
            type="button"
            aria-label="Swap striker and non-striker"
            title="Swap striker and non-striker"
            disabled={Boolean(innings.pending_action) || !strikerId || !nonStrikerId}
            onClick={swapBatters}
            className="mb-0.5 grid min-h-11 min-w-11 place-items-center rounded-lg bg-transparent text-[var(--brand)] disabled:opacity-40"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" className="size-5">
              <path d="M6.3 9.7A6.8 6.8 0 0 1 17 6.3l1.1-1.1a.7.7 0 0 1 1.2.4l.5 4.8a.7.7 0 0 1-.8.8l-4.8-.5a.7.7 0 0 1-.4-1.2l1-1A4.8 4.8 0 0 0 8.2 10a1 1 0 1 1-1.9-.3Z" fill="currentColor" />
              <path d="M17.7 14.3A6.8 6.8 0 0 1 7 17.7l-1.1 1.1a.7.7 0 0 1-1.2-.4l-.5-4.8a.7.7 0 0 1 .8-.8l4.8.5a.7.7 0 0 1 .4 1.2l-1 1A4.8 4.8 0 0 0 15.8 14a1 1 0 1 1 1.9.3Z" fill="currentColor" />
            </svg>
          </button>
          <PlayerSelect label="Non-striker" value={nonStrikerId} rows={availableBattingRows} names={names} onChange={changeNonStriker} disabled={Boolean(innings.pending_action)} allowEmpty={allowNoNonStriker} emptyLabel="No non-striker" />
          <div className="col-span-3">
            <PlayerSelect label="Bowler" value={bowlerId} rows={bowlingRows.filter((row) => row.player_id !== strikerId && (!nonStrikerId || row.player_id !== nonStrikerId))} names={names} onChange={setBowlerId} disabled={Boolean(innings.pending_action)} />
          </div>
        </div>
      </section>
      <section className="rounded-lg bg-white p-3">
        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3, 4, 5, 6].map((runs) => <button key={runs} type="button" aria-pressed={selectedRun === runs} disabled={isSubmitting || Boolean(innings.pending_action)} onClick={() => void record(runs)} className={`aspect-square min-h-10 rounded-full border-2 text-sm font-black disabled:opacity-50 ${selectedRun === runs ? "border-stone-950 bg-[var(--brand)] text-white shadow-sm ring-2 ring-amber-300" : "border-[var(--brand)] text-[var(--brand)]"}`}>{selectedRun === runs ? "✓ " : ""}{runs}</button>)}
          <button onClick={() => void undo()} className="aspect-square rounded-full bg-stone-900 text-xs font-bold text-white">Undo</button>
        </div>
        <div className="mt-3 border-t border-[var(--line)] pt-3">
          <div className="mb-3 flex flex-wrap gap-2">
            {(["wide", "no_ball", "bye", "leg_bye"] as const).map((type) => <button key={type} type="button" aria-pressed={extraType === type} disabled={isSubmitting || Boolean(innings.pending_action)} onClick={() => toggleExtraType(type)} className={`min-h-10 rounded-lg px-3 text-sm font-bold capitalize disabled:opacity-50 ${extraType === type ? "border-2 border-stone-950 bg-[var(--brand)] text-white shadow-sm" : "border border-[var(--line)]"}`}>{extraType === type ? "✓ " : ""}{type.replace("_", " ")}</button>)}
            <button type="button" aria-pressed={wicket} disabled={isSubmitting || Boolean(innings.pending_action)} onClick={() => setWicket(!wicket)} className={`min-h-10 rounded-lg px-3 text-sm font-bold disabled:opacity-50 ${wicket ? "border-2 border-stone-950 bg-red-600 text-white shadow-sm" : "border border-[var(--line)] text-red-700"}`}>{wicket ? "✓ " : ""}Wicket</button>
          </div>
          {extraType === "no_ball" && <NoBallRunsSourceControl value={noBallRunsSource} onChange={setNoBallRunsSource} />}
          {wicket && <div className="mb-3 grid gap-2 sm:grid-cols-2"><PlayerSelect label="Dismissed batter" value={dismissedPlayerId} rows={availableBattingRows.filter((row) => row.player_id === strikerId || row.player_id === nonStrikerId)} names={names} onChange={setDismissedPlayerId} /><label className="block text-sm font-semibold">Dismissal<select value={dismissal} onChange={(event) => { setDismissal(event.target.value); if (dismissalNeedsFielder(event.target.value) && !fielderId) setFielderId(bowlingRows[0]?.player_id ?? ""); }} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">{["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "retired_hurt"].map((kind) => <option key={kind} value={kind}>{kind.replace("_", " ")}</option>)}</select></label>{dismissalNeedsFielder(dismissal) && <PlayerSelect label="Fielder involved" value={fielderId} rows={bowlingRows} names={names} onChange={setFielderId} />}</div>}
          <div className="rounded-lg border border-[var(--line)] p-3">
            <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={catchDropped} disabled={isSubmitting || Boolean(innings.pending_action)} onChange={(event) => setCatchDropped(event.target.checked)} /> Dropped catch on this ball</label>
            {catchDropped && <div className="mt-3"><PlayerSelect label="Who dropped the catch?" value={catchDropFielderId} rows={bowlingRows} names={names} onChange={setCatchDropFielderId} /></div>}
          </div>
        </div>
      </section>
      <section className="rounded-lg bg-white p-2 text-sm">
        <div className="flex items-center justify-between gap-3">
          <p className="truncate"><strong>Keeper:</strong> {names.get(innings.wicket_keeper_id ?? "") ?? "-"} <span className="mx-1 text-[var(--muted)]">|</span> <strong>Umpire:</strong> {names.get(innings.umpire_id ?? "") ?? "-"}</p>
          <button type="button" onClick={() => setShowRoleEditor(!showRoleEditor)} className="shrink-0 rounded-lg border border-[var(--line)] bg-white px-3 py-2 text-xs font-bold text-[var(--brand)]">{showRoleEditor ? "Close" : "Change"}</button>
        </div>
        {showRoleEditor && <div className="mt-3 grid gap-3 sm:grid-cols-2"><PlayerSelect label="Wicket keeper" value={wicketKeeperId} rows={bowlingRows.filter((row) => row.player_id !== strikerId && (!nonStrikerId || row.player_id !== nonStrikerId))} names={names} onChange={setWicketKeeperId} /><PlayerSelect label="Umpire" value={umpireId} rows={battingRows} names={names} onChange={setUmpireId} /><button type="button" onClick={() => void saveRoles()} className="min-h-11 rounded-lg bg-[var(--brand)] text-sm font-bold text-white sm:col-span-2">Save keeper / umpire</button></div>}
      </section>
    </div>
  );
}

function NoNonStrikerControl({ match, onChanged, onMessage }: { match: MatchRow; onChanged: () => Promise<void>; onMessage: (message: string) => void }) {
  const [isSaving, setIsSaving] = useState(false);
  async function updateMode(nextValue: boolean) {
    setIsSaving(true);
    const response = await fetch(`/api/matches/${match.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ singleBatterMode: nextValue }) });
    const body = await response.json().catch(() => null);
    setIsSaving(false);
    if (!response.ok) onMessage(body?.message ?? "Unable to update match mode.");
    else {
      onMessage(nextValue ? "No-non-striker is allowed. You can leave non-striker blank when needed." : "No-non-striker is off. A striker and non-striker are required.");
      await onChanged();
    }
  }

  return (
    <section className="rounded-lg border border-amber-200 bg-amber-50 p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-bold text-amber-950">Allow no non-striker</h2>
          <p className="mt-1 text-sm text-amber-900">{match.single_batter_mode ? "On: two batters rotate normally; if non-striker is blank, strike will not rotate." : "Off: every delivery requires both striker and non-striker."}</p>
        </div>
        <button type="button" disabled={isSaving} onClick={() => void updateMode(!match.single_batter_mode)} className="min-h-10 rounded-lg bg-white px-3 text-sm font-black text-amber-950 shadow-sm disabled:opacity-60">
          {isSaving ? "Saving..." : match.single_batter_mode ? "Require non-striker" : "Allow blank non-striker"}
        </button>
      </div>
    </section>
  );
}

function CorrectionPanel({ match, players, squads, summaries, onChanged }: { match: MatchRow; players: PlayerRow[]; squads: SquadRow[]; summaries: ReturnType<typeof summarizeInnings>[]; onChanged: () => Promise<void> }) {
  const [selectedDeliveryId, setSelectedDeliveryId] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [message, setMessage] = useState("");
  const names = new Map(players.map((player) => [player.id, player.name]));
  const items = summaries
    .flatMap((summary) => summary.deliveries.map((delivery) => ({ summary, delivery })))
    .sort((first, second) => first.summary.innings.innings_number - second.summary.innings.innings_number || first.delivery.sequence_number - second.delivery.sequence_number);
  const selectedIndex = Math.max(0, items.findIndex((item) => item.delivery.id === selectedDeliveryId));
  const selected = items[selectedIndex] ?? null;

  useEffect(() => {
    if (items.length && !items.some((item) => item.delivery.id === selectedDeliveryId)) {
      setSelectedDeliveryId(items.at(-1)?.delivery.id ?? "");
    }
  }, [items, selectedDeliveryId]);

  function moveSelection(delta: number) {
    const nextIndex = Math.min(items.length - 1, Math.max(0, selectedIndex + delta));
    setSelectedDeliveryId(items[nextIndex]?.delivery.id ?? "");
  }

  return (
    <section className="space-y-4">
      <div className="rounded-lg bg-white p-4 shadow-sm">
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--brand)]">Umpire tools</p>
        <h2 className="mt-1 font-black">Corrections</h2>
        <p className="mt-2 text-sm text-[var(--muted)]">Edit an existing ball or add a missing ball at the end. Scorecards, target, and winner recalculate after each save.</p>
      </div>
      {message && <p className="rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-[var(--brand-dark)]">{message}</p>}
      <NoNonStrikerControl match={match} onChanged={onChanged} onMessage={setMessage} />
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => setIsAdding(false)} className={`min-h-10 rounded-lg text-sm font-bold ${!isAdding ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>Edit balls</button>
        <button type="button" onClick={() => setIsAdding(true)} className={`min-h-10 rounded-lg text-sm font-bold ${isAdding ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>Add ball at end</button>
      </div>
      {isAdding ? (
        <AddDeliveryEditor match={match} squads={squads} summaries={summaries} names={names} onChanged={onChanged} onMessage={setMessage} />
      ) : selected ? (
        <>
          <div className="rounded-lg border border-[var(--line)] bg-white p-3">
            <label className="block text-sm font-semibold">Jump to ball
              <select value={selected.delivery.id} onChange={(event) => setSelectedDeliveryId(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">
                {items.map((item, index) => <option key={item.delivery.id} value={item.delivery.id}>{index + 1}. {ordinal(item.summary.innings.innings_number)} inn - {item.delivery.over_number}.{item.delivery.ball_in_over} - {deliveryLabel(item.delivery)}</option>)}
              </select>
            </label>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button type="button" disabled={selectedIndex === 0} onClick={() => moveSelection(-1)} className="min-h-10 rounded-lg border border-[var(--line)] text-sm font-bold disabled:opacity-50">Previous ball</button>
              <button type="button" disabled={selectedIndex >= items.length - 1} onClick={() => moveSelection(1)} className="min-h-10 rounded-lg border border-[var(--line)] text-sm font-bold disabled:opacity-50">Next ball</button>
            </div>
          </div>
          <DeliveryCorrectionEditor match={match} squads={squads} summary={selected.summary} delivery={selected.delivery} names={names} onChanged={onChanged} onMessage={setMessage} />
        </>
      ) : <p className="rounded-lg bg-white p-4 text-sm text-[var(--muted)]">No deliveries have been recorded yet. Use Add ball at end to enter one.</p>}
    </section>
  );
}

function AddDeliveryEditor({ match, squads, summaries, names, onChanged, onMessage }: { match: MatchRow; squads: SquadRow[]; summaries: ReturnType<typeof summarizeInnings>[]; names: Map<string, string>; onChanged: () => Promise<void>; onMessage: (message: string) => void }) {
  const allowNoNonStriker = match.single_batter_mode;
  const [inningsId, setInningsId] = useState(summaries.at(-1)?.innings.id ?? "");
  const summary = summaries.find((item) => item.innings.id === inningsId) ?? summaries.at(-1) ?? null;
  const battingRows = useMemo(() => summary ? rowsForSide(squads, match, summary.innings.batting_team_side) : [], [match, squads, summary?.innings.batting_team_side]);
  const bowlingRows = useMemo(() => summary ? rowsForOppositeSide(squads, match, summary.innings.batting_team_side) : [], [match, squads, summary?.innings.batting_team_side]);
  const [strikerId, setStrikerId] = useState("");
  const [nonStrikerId, setNonStrikerId] = useState("");
  const [bowlerId, setBowlerId] = useState("");
  const [wicketKeeperId, setWicketKeeperId] = useState("");
  const [batterRuns, setBatterRuns] = useState(0);
  const [extraType, setExtraType] = useState<ExtraType>("");
  const [extraRuns, setExtraRuns] = useState(0);
  const [noBallRunsSource, setNoBallRunsSource] = useState<NoBallRunsSource>("bat");
  const [isWicket, setIsWicket] = useState(false);
  const [dismissal, setDismissal] = useState<EditableDismissal>("bowled");
  const [dismissedPlayerId, setDismissedPlayerId] = useState("");
  const [fielderId, setFielderId] = useState("");
  const [catchDropped, setCatchDropped] = useState(false);
  const [catchDropFielderId, setCatchDropFielderId] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!summary) return;
    const striker = summary.innings.striker_id ?? battingRows[0]?.player_id ?? "";
    const nonStriker = summary.innings.non_striker_id ?? battingRows.find((row) => row.player_id !== striker)?.player_id ?? "";
    setStrikerId(striker);
    setNonStrikerId(nonStriker);
    setBowlerId(summary.innings.bowler_id ?? bowlingRows[0]?.player_id ?? "");
    setWicketKeeperId(summary.innings.wicket_keeper_id ?? bowlingRows[1]?.player_id ?? bowlingRows[0]?.player_id ?? "");
    setDismissedPlayerId(striker);
    setFielderId(bowlingRows[0]?.player_id ?? "");
    setCatchDropFielderId(bowlingRows[0]?.player_id ?? "");
  }, [summary?.innings.id, battingRows, bowlingRows]);

  if (!summary) return <p className="rounded-lg bg-white p-4 text-sm text-[var(--muted)]">Create an innings before adding a ball.</p>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!summary) return;
    setIsSaving(true);
    const response = await fetch(`/api/matches/${match.id}/deliveries`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inningsId,
        strikerId,
        nonStrikerId: allowNoNonStriker ? nonStrikerId || null : nonStrikerId,
        bowlerId,
        wicketKeeperId,
        batterRuns: !extraType || extraType === "no_ball" ? batterRuns : 0,
        extraType,
        extraRuns: extraType === "no_ball" ? 1 : extraType ? extraRuns : 0,
        noBallRunsSource: extraType === "no_ball" ? noBallRunsSource : undefined,
        isWicket,
        dismissal: isWicket ? dismissal : undefined,
        dismissedPlayerId: isWicket ? dismissedPlayerId : null,
        fielderId: isWicket && dismissalNeedsFielder(dismissal) ? fielderId : null,
        catchDropped,
        catchDropFielderId: catchDropped ? catchDropFielderId : null,
      }),
    });
    const body = await response.json().catch(() => null);
    setIsSaving(false);
    if (!response.ok) onMessage(body?.message ?? "Unable to add delivery.");
    else {
      onMessage(`Added ball to ${ordinal(summary.innings.innings_number)} innings.`);
      setBatterRuns(0);
      setExtraType("");
      setExtraRuns(0);
      setNoBallRunsSource("bat");
      setIsWicket(false);
      setCatchDropped(false);
      await onChanged();
    }
  }

  const currentBatterRows = battingRows.filter((row) => row.player_id === strikerId || row.player_id === nonStrikerId);

  return (
    <form onSubmit={(event) => void submit(event)} className="rounded-lg border border-[var(--line)] bg-white p-3">
      <label className="block text-sm font-semibold">Add to innings
        <select value={inningsId} onChange={(event) => setInningsId(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">
          {summaries.map((item) => <option key={item.innings.id} value={item.innings.id}>{ordinal(item.innings.innings_number)} innings - {teamName(match, item.innings.batting_team_side)} ({item.runs}-{item.wickets})</option>)}
        </select>
      </label>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <PlayerSelect label="Striker" value={strikerId} rows={battingRows.filter((row) => row.player_id !== nonStrikerId)} names={names} onChange={(value) => { setStrikerId(value); if (!dismissedPlayerId || dismissedPlayerId === strikerId || ![value, nonStrikerId].filter(Boolean).includes(dismissedPlayerId)) setDismissedPlayerId(value); }} />
        <PlayerSelect label="Non-striker" value={nonStrikerId} rows={battingRows.filter((row) => row.player_id !== strikerId)} names={names} onChange={(value) => { setNonStrikerId(value); if (dismissedPlayerId && dismissedPlayerId !== strikerId && dismissedPlayerId !== value) setDismissedPlayerId(strikerId); }} allowEmpty={allowNoNonStriker} emptyLabel="No non-striker" />
        <PlayerSelect label="Bowler" value={bowlerId} rows={bowlingRows.filter((row) => row.player_id !== strikerId && (!nonStrikerId || row.player_id !== nonStrikerId))} names={names} onChange={setBowlerId} />
        <PlayerSelect label="Wicket keeper" value={wicketKeeperId} rows={bowlingRows.filter((row) => row.player_id !== strikerId && (!nonStrikerId || row.player_id !== nonStrikerId))} names={names} onChange={setWicketKeeperId} />
      </div>
      <div className="mt-4 rounded-lg bg-stone-50 p-3">
        <p className="text-sm font-black">Recorded ball</p>
        <div className="mt-3 grid grid-cols-4 gap-2">
          {[0, 1, 2, 3, 4, 5, 6].map((runs) => <button key={runs} type="button" aria-pressed={batterRuns === runs} onClick={() => setBatterRuns(runs)} className={`aspect-square rounded-full border-2 text-sm font-black ${batterRuns === runs ? "border-stone-950 bg-[var(--brand)] text-white" : "border-[var(--brand)] text-[var(--brand)]"}`}>{runs}</button>)}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold">Extra type<select value={extraType} onChange={(event) => { const next = event.target.value as ExtraType; setExtraType(next); setExtraRuns(next === "no_ball" ? 1 : next ? Math.max(1, extraRuns || 1) : 0); if (next && next !== "no_ball") setBatterRuns(0); if (next === "no_ball") setNoBallRunsSource("bat"); }} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal"><option value="">No extra</option><option value="wide">Wide</option><option value="no_ball">No ball</option><option value="bye">Bye</option><option value="leg_bye">Leg bye</option></select></label>
          {extraType !== "no_ball" && <label className="block text-sm font-semibold">Extra runs<input type="number" min="0" max="10" disabled={!extraType} value={extraType ? extraRuns : 0} onChange={(event) => setExtraRuns(Number(event.target.value) || 0)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal disabled:bg-stone-100" /></label>}
        </div>
        {extraType === "no_ball" && <NoBallRunsSourceControl value={noBallRunsSource} onChange={setNoBallRunsSource} />}
        {extraType === "wide" && <p className="mt-2 text-xs font-semibold text-amber-900">Wide + runs are all saved as wide extras.</p>}
      </div>
      <div className="mt-4 rounded-lg border border-[var(--line)] p-3">
        <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={isWicket} onChange={(event) => setIsWicket(event.target.checked)} /> Wicket on this ball</label>
        {isWicket && <div className="mt-3 grid gap-3 sm:grid-cols-2"><PlayerSelect label="Dismissed batter" value={dismissedPlayerId} rows={currentBatterRows.length ? currentBatterRows : battingRows} names={names} onChange={setDismissedPlayerId} /><label className="block text-sm font-semibold">Dismissal<select value={dismissal} onChange={(event) => { const nextDismissal = event.target.value as EditableDismissal; setDismissal(nextDismissal); if (dismissalNeedsFielder(nextDismissal) && !fielderId) setFielderId(bowlingRows[0]?.player_id ?? ""); }} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">{["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "retired_hurt"].map((kind) => <option key={kind} value={kind}>{kind.replace("_", " ")}</option>)}</select></label>{dismissalNeedsFielder(dismissal) && <PlayerSelect label="Fielder involved" value={fielderId} rows={bowlingRows} names={names} onChange={setFielderId} />}</div>}
      </div>
      <div className="mt-4 rounded-lg border border-[var(--line)] p-3">
        <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={catchDropped} onChange={(event) => setCatchDropped(event.target.checked)} /> Dropped catch on this ball</label>
        {catchDropped && <div className="mt-3"><PlayerSelect label="Who dropped the catch?" value={catchDropFielderId} rows={bowlingRows} names={names} onChange={setCatchDropFielderId} /></div>}
      </div>
      <button disabled={isSaving} className="mt-4 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white disabled:opacity-60">{isSaving ? "Adding ball..." : "Add ball"}</button>
    </form>
  );
}

function DeliveryCorrectionEditor({ match, squads, summary, delivery, names, onChanged, onMessage }: { match: MatchRow; squads: SquadRow[]; summary: ReturnType<typeof summarizeInnings>; delivery: DeliveryRow; names: Map<string, string>; onChanged: () => Promise<void>; onMessage: (message: string) => void }) {
  const allowNoNonStriker = match.single_batter_mode;
  const battingRows = rowsForSide(squads, match, summary.innings.batting_team_side);
  const bowlingRows = rowsForOppositeSide(squads, match, summary.innings.batting_team_side);
  const [strikerId, setStrikerId] = useState(delivery.striker_id);
  const [nonStrikerId, setNonStrikerId] = useState(delivery.non_striker_id ?? "");
  const [bowlerId, setBowlerId] = useState(delivery.bowler_id);
  const [wicketKeeperId, setWicketKeeperId] = useState(summary.innings.wicket_keeper_id ?? "");
  const [batterRuns, setBatterRuns] = useState(deliveryPrimaryRuns(delivery));
  const [extraType, setExtraType] = useState<ExtraType>(deliveryExtraType(delivery));
  const [extraRuns, setExtraRuns] = useState(deliveryExtraRuns(delivery));
  const [noBallRunsSource, setNoBallRunsSource] = useState<NoBallRunsSource>(deliveryNoBallRunsSource(delivery));
  const [isWicket, setIsWicket] = useState(delivery.is_wicket);
  const [dismissal, setDismissal] = useState<EditableDismissal>(isEditableDismissal(delivery.dismissal) ? delivery.dismissal : "bowled");
  const [dismissedPlayerId, setDismissedPlayerId] = useState(delivery.dismissed_player_id ?? delivery.striker_id);
  const [fielderId, setFielderId] = useState(delivery.fielder_id ?? "");
  const [catchDropped, setCatchDropped] = useState(delivery.catch_dropped);
  const [catchDropFielderId, setCatchDropFielderId] = useState(delivery.catch_drop_fielder_id ?? "");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setStrikerId(delivery.striker_id);
    setNonStrikerId(delivery.non_striker_id ?? "");
    setBowlerId(delivery.bowler_id);
    setWicketKeeperId(summary.innings.wicket_keeper_id ?? "");
    setBatterRuns(deliveryPrimaryRuns(delivery));
    setExtraType(deliveryExtraType(delivery));
    setExtraRuns(deliveryExtraRuns(delivery));
    setNoBallRunsSource(deliveryNoBallRunsSource(delivery));
    setIsWicket(delivery.is_wicket);
    setDismissal(isEditableDismissal(delivery.dismissal) ? delivery.dismissal : "bowled");
    setDismissedPlayerId(delivery.dismissed_player_id ?? delivery.striker_id);
    setFielderId(delivery.fielder_id ?? "");
    setCatchDropped(delivery.catch_dropped);
    setCatchDropFielderId(delivery.catch_drop_fielder_id ?? "");
  }, [delivery, summary.innings.wicket_keeper_id]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    const response = await fetch(`/api/matches/${match.id}/deliveries/${delivery.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        strikerId,
        nonStrikerId: allowNoNonStriker ? nonStrikerId || null : nonStrikerId,
        bowlerId,
        wicketKeeperId,
        batterRuns: !extraType || extraType === "no_ball" ? batterRuns : 0,
        extraType,
        extraRuns: extraType === "no_ball" ? 1 : extraType ? extraRuns : 0,
        noBallRunsSource: extraType === "no_ball" ? noBallRunsSource : undefined,
        isWicket,
        dismissal: isWicket ? dismissal : undefined,
        dismissedPlayerId: isWicket ? dismissedPlayerId : null,
        fielderId: isWicket && dismissalNeedsFielder(dismissal) ? fielderId : null,
        catchDropped,
        catchDropFielderId: catchDropped ? catchDropFielderId : null,
      }),
    });
    const body = await response.json().catch(() => null);
    setIsSaving(false);
    if (!response.ok) onMessage(body?.message ?? "Unable to save delivery correction.");
    else {
      onMessage(`Saved correction for ${ordinal(summary.innings.innings_number)} innings, ball ${delivery.over_number}.${delivery.ball_in_over}.`);
      await onChanged();
    }
  }

  const currentBatterRows = battingRows.filter((row) => row.player_id === strikerId || row.player_id === nonStrikerId);

  return (
    <form onSubmit={(event) => void submit(event)} className="rounded-lg border border-[var(--line)] p-3">
      <div className="mb-3 rounded-lg bg-stone-50 p-3 text-sm">
        <p className="font-black">{teamName(match, summary.innings.batting_team_side)} - {ordinal(summary.innings.innings_number)} innings, ball {delivery.over_number}.{delivery.ball_in_over}</p>
        <p className="mt-1 text-[var(--muted)]">Currently: {deliveryLabel(delivery)} ({deliveryRuns(delivery)} run{deliveryRuns(delivery) === 1 ? "" : "s"}) - {names.get(delivery.bowler_id) ?? "Unknown bowler"} to {names.get(delivery.striker_id) ?? "Unknown batter"}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <PlayerSelect label="Striker" value={strikerId} rows={battingRows.filter((row) => row.player_id !== nonStrikerId)} names={names} onChange={(value) => { setStrikerId(value); if (!dismissedPlayerId || dismissedPlayerId === strikerId || ![value, nonStrikerId].filter(Boolean).includes(dismissedPlayerId)) setDismissedPlayerId(value); }} />
        <PlayerSelect label="Non-striker" value={nonStrikerId} rows={battingRows.filter((row) => row.player_id !== strikerId)} names={names} onChange={(value) => { setNonStrikerId(value); if (dismissedPlayerId && dismissedPlayerId !== strikerId && dismissedPlayerId !== value) setDismissedPlayerId(strikerId); }} allowEmpty={allowNoNonStriker} emptyLabel="No non-striker" />
        <PlayerSelect label="Bowler" value={bowlerId} rows={bowlingRows.filter((row) => row.player_id !== strikerId && (!nonStrikerId || row.player_id !== nonStrikerId))} names={names} onChange={setBowlerId} />
        <PlayerSelect label="Wicket keeper" value={wicketKeeperId} rows={bowlingRows.filter((row) => row.player_id !== strikerId && (!nonStrikerId || row.player_id !== nonStrikerId))} names={names} onChange={setWicketKeeperId} />
      </div>
      <div className="mt-4 rounded-lg bg-stone-50 p-3">
        <p className="text-sm font-black">Recorded ball</p>
        <div className="mt-3 grid grid-cols-4 gap-2">
          {[0, 1, 2, 3, 4, 5, 6].map((runs) => <button key={runs} type="button" aria-pressed={batterRuns === runs} onClick={() => setBatterRuns(runs)} className={`aspect-square rounded-full border-2 text-sm font-black ${batterRuns === runs ? "border-stone-950 bg-[var(--brand)] text-white" : "border-[var(--brand)] text-[var(--brand)]"}`}>{runs}</button>)}
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-semibold">Extra type<select value={extraType} onChange={(event) => { const next = event.target.value as ExtraType; setExtraType(next); setExtraRuns(next === "no_ball" ? 1 : next ? Math.max(1, extraRuns || 1) : 0); if (next && next !== "no_ball") setBatterRuns(0); if (next === "no_ball") setNoBallRunsSource("bat"); }} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal"><option value="">No extra</option><option value="wide">Wide</option><option value="no_ball">No ball</option><option value="bye">Bye</option><option value="leg_bye">Leg bye</option></select></label>
          {extraType !== "no_ball" && <label className="block text-sm font-semibold">Extra runs<input type="number" min="0" max="10" disabled={!extraType} value={extraType ? extraRuns : 0} onChange={(event) => setExtraRuns(Number(event.target.value) || 0)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal disabled:bg-stone-100" /></label>}
        </div>
        {extraType === "no_ball" && <NoBallRunsSourceControl value={noBallRunsSource} onChange={setNoBallRunsSource} />}
        {extraType === "wide" && <p className="mt-2 text-xs font-semibold text-amber-900">Wide + runs are all saved as wide extras.</p>}
      </div>
      <div className="mt-4 rounded-lg border border-[var(--line)] p-3">
        <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={isWicket} onChange={(event) => setIsWicket(event.target.checked)} /> Wicket on this ball</label>
        {isWicket && <div className="mt-3 grid gap-3 sm:grid-cols-2"><PlayerSelect label="Dismissed batter" value={dismissedPlayerId} rows={currentBatterRows.length ? currentBatterRows : battingRows} names={names} onChange={setDismissedPlayerId} /><label className="block text-sm font-semibold">Dismissal<select value={dismissal} onChange={(event) => { const nextDismissal = event.target.value as EditableDismissal; setDismissal(nextDismissal); if (dismissalNeedsFielder(nextDismissal) && !fielderId) setFielderId(bowlingRows[0]?.player_id ?? ""); }} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">{["bowled", "caught", "lbw", "run_out", "stumped", "hit_wicket", "retired_hurt"].map((kind) => <option key={kind} value={kind}>{kind.replace("_", " ")}</option>)}</select></label>{dismissalNeedsFielder(dismissal) && <PlayerSelect label="Fielder involved" value={fielderId} rows={bowlingRows} names={names} onChange={setFielderId} />}</div>}
      </div>
      <div className="mt-4 rounded-lg border border-[var(--line)] p-3">
        <label className="flex items-center gap-2 text-sm font-bold"><input type="checkbox" checked={catchDropped} onChange={(event) => setCatchDropped(event.target.checked)} /> Dropped catch on this ball</label>
        {catchDropped && <div className="mt-3"><PlayerSelect label="Who dropped the catch?" value={catchDropFielderId} rows={bowlingRows} names={names} onChange={setCatchDropFielderId} /></div>}
      </div>
      <button disabled={isSaving} className="mt-4 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white disabled:opacity-60">{isSaving ? "Saving correction..." : "Save this ball"}</button>
    </form>
  );
}

function ParticipantModal({ match, innings, summary, players, battingRows, bowlingRows, names, onChanged, onInningsUpdated, onMessage }: { match: MatchRow; innings: InningsRow; summary: ReturnType<typeof summarizeInnings>; players: PlayerRow[]; battingRows: SquadRow[]; bowlingRows: SquadRow[]; names: Map<string, string>; onChanged: () => Promise<void>; onInningsUpdated: (innings: InningsRow) => void; onMessage: (message: string) => void }) {
  const dismissed = innings.pending_dismissed_player_id ? players.find((player) => player.id === innings.pending_dismissed_player_id)?.name ?? "Dismissed batter" : "Dismissed batter";
  const allowNoNonStriker = match.single_batter_mode;
  const currentBatterIds = [innings.striker_id, innings.non_striker_id].filter((playerId): playerId is string => Boolean(playerId));
  const [playerId, setPlayerId] = useState("");
  const [incomingPosition, setIncomingPosition] = useState<"striker" | "non_striker">("striker");
  const [allowConsecutive, setAllowConsecutive] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const eligibleIncoming = battingRows.filter((row) => !currentBatterIds.includes(row.player_id));
  const eligibleBowlers = bowlingRows.filter((row) => row.player_id !== innings.pending_previous_bowler_id && !currentBatterIds.includes(row.player_id));
  const safeBowlingRows = bowlingRows.filter((row) => !currentBatterIds.includes(row.player_id));
  const rows = innings.pending_action === "incoming_batter" ? eligibleIncoming : eligibleBowlers.length ? eligibleBowlers : safeBowlingRows;
  const actionTitle = innings.pending_action === "incoming_batter" ? "Choose incoming batter" : "Choose next bowler";
  const isRunOutReplacement = innings.pending_action === "incoming_batter" && summary.deliveries.at(-1)?.dismissal === "run_out" && currentBatterIds.length > 0;
  const remainingBatterName = names.get(innings.striker_id ?? innings.non_striker_id ?? "") ?? "the remaining batter";
  const defaultPlayerId = rows[0]?.player_id ?? "";

  // Default the modal to the first eligible selection whenever the required action changes.
  useEffect(() => {
    setPlayerId(defaultPlayerId);
    setIncomingPosition("striker");
  }, [innings.id, innings.pending_action, defaultPlayerId]);

  async function saveSelection() {
    if (!playerId || isSaving) return;
    setIsSaving(true);
    const response = await fetch(`/api/matches/${match.id}/participants`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: innings.pending_action, playerId, allowConsecutive, incomingPosition: isRunOutReplacement ? incomingPosition : undefined }) });
    const body = await response.json().catch(() => null) as ({ innings?: InningsRow; nextAction?: "next_bowler" | null; message?: string } | null);
    setIsSaving(false);
    if (!response.ok) onMessage(body?.message ?? "Unable to save selection.");
    else {
      onMessage(body?.nextAction === "next_bowler" ? "Incoming batter saved. Now choose the next bowler." : "Selection saved. You can record the next delivery.");
      if (body?.innings) onInningsUpdated(body.innings);
      else await onChanged();
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void saveSelection();
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/35 sm:items-center sm:justify-center sm:p-4">
      <form onSubmit={(event) => void submit(event)} className="w-full rounded-t-3xl bg-white p-5 shadow-2xl sm:max-w-md sm:rounded-3xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--brand)]">Scoring paused</p>
            <h2 className="mt-1 text-xl font-black">{actionTitle}</h2>
          </div>
          <button type="button" disabled={isSaving || !playerId} onClick={() => void saveSelection()} aria-label="Save selected player" className="grid size-9 shrink-0 place-items-center rounded-full text-2xl font-normal leading-none text-[var(--muted)] hover:bg-stone-100 disabled:opacity-50">&times;</button>
        </div>
        <div className="mt-4 grid grid-cols-3 gap-2 text-center text-sm">
          <SmallMatchMetric label="Score" value={`${summary.runs}-${summary.wickets}`} />
          <SmallMatchMetric label="Overs" value={summary.overs} />
          <SmallMatchMetric label="Wickets" value={summary.wickets} />
        </div>
        {innings.pending_action === "incoming_batter" ? (
          <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm font-semibold text-red-700">{dismissed} is out. Select the next batter before another ball can be recorded.</p>
        ) : (
          <p className="mt-4 rounded-lg bg-emerald-50 p-3 text-sm font-semibold text-[var(--brand-dark)]">Over {innings.pending_completed_over ?? "-"} complete. Previous bowler: {names.get(innings.pending_previous_bowler_id ?? "") ?? "Unknown"}.</p>
        )}
        <PlayerSelect label={innings.pending_action === "incoming_batter" ? "Incoming batter" : "Next bowler"} value={playerId} rows={rows} names={names} onChange={setPlayerId} />
        {isRunOutReplacement && (
          <fieldset className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3">
            <legend className="text-sm font-black text-amber-950">Where should the incoming batter stand?</legend>
            <p className="mt-1 text-xs text-amber-900">For a run out, use the final positions after the attempted run. {remainingBatterName} will take the other end.</p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {(["striker", "non_striker"] as const).map((position) => (
                <button key={position} type="button" aria-pressed={incomingPosition === position} onClick={() => setIncomingPosition(position)} className={`flex min-h-11 items-center justify-center rounded-lg border px-3 text-sm font-bold ${incomingPosition === position ? "border-[var(--brand)] bg-white text-[var(--brand-dark)] shadow-sm ring-2 ring-emerald-100" : "border-amber-200 bg-amber-100/50 text-amber-900"}`}>
                  {position === "striker" ? "New batter on strike" : "New batter non-striker"}
                </button>
              ))}
            </div>
          </fieldset>
        )}
        {innings.pending_action === "next_bowler" && rows.length === 1 && rows[0]?.player_id === innings.pending_previous_bowler_id && (
          <label className="mt-4 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <input type="checkbox" checked={allowConsecutive} onChange={(event) => setAllowConsecutive(event.target.checked)} />
            Friendly-match override: allow the same bowler to bowl consecutive overs.
          </label>
        )}
        <button disabled={isSaving || !playerId} className="mt-5 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-bold text-white disabled:opacity-60">{isSaving ? "Saving..." : "Save selection"}</button>
      </form>
    </div>
  );
}

function CompactCurrentOver({ innings, summary, names }: { innings: InningsRow; summary: ReturnType<typeof summarizeInnings>; names: Map<string, string> }) {
  const lastDelivery = summary.deliveries.at(-1);
  const currentOverNumber = innings.pending_action === "next_bowler" && lastDelivery ? lastDelivery.over_number : Math.floor(summary.legalBalls / 6);
  const deliveries = summary.deliveries.filter((delivery) => delivery.over_number === currentOverNumber);
  return (
    <div className="mt-3 rounded-lg bg-white/10 p-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-black text-emerald-50">This over</p>
        <p className="text-base font-black text-emerald-50">Over {currentOverNumber + 1}</p>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {deliveries.length ? deliveries.map((delivery) => (
          <span key={delivery.id} aria-label={deliveryAccessibleLabel(delivery, names)} title={deliveryAccessibleLabel(delivery, names)} className="grid size-9 place-items-center rounded-full border border-emerald-100/50 bg-white/15 text-sm font-black text-white">
            {deliveryLabel(delivery)}
          </span>
        )) : <p className="text-sm font-semibold text-emerald-50">No balls yet.</p>}
      </div>
    </div>
  );
}

function ChasePanel({ chase, compact = false }: { chase: NonNullable<ReturnType<typeof getChaseInfo>>; compact?: boolean }) {
  return (
    <div className={`${compact ? "mt-2 bg-white/10 text-white" : "bg-amber-50 text-amber-950"} rounded-lg p-3`}>
      <p className="text-lg font-black leading-tight">{chase.sentence}</p>
      <div className="mt-2 grid grid-cols-3 gap-2 text-center">
        <CriticalMatchMetric label="Target" value={chase.target} />
        <CriticalMatchMetric label="Balls left" value={chase.ballsRemaining} />
        <CriticalMatchMetric label="Req RR" value={formatRate(chase.requiredRunRate)} />
      </div>
    </div>
  );
}

function TeamComparison({ match, summaries }: { match: MatchRow; summaries: ReturnType<typeof summarizeInnings>[] }) {
  return (
    <section className="grid grid-cols-2 gap-3">
      {(["a", "b"] as const).map((side) => {
        const summary = summaries.find((item) => item.innings.batting_team_side === side && item.innings.innings_kind !== "super_over");
        return (
          <Link key={side} href={`/matches/${match.id}?tab=scorecard&side=${side}`} className="rounded-lg bg-white p-4 transition hover:shadow-sm focus:outline-none focus:ring-2 focus:ring-[var(--brand)]">
            <p className="truncate text-sm font-black">{teamName(match, side)}</p>
            <p className="mt-2 text-2xl font-black text-[var(--brand)]">{summary ? `${summary.runs}-${summary.wickets}` : "0-0"}</p>
            <p className="text-xs text-[var(--muted)]">{summary ? `${summary.overs} overs - View scorecard` : "Not batted"}</p>
          </Link>
        );
      })}
    </section>
  );
}

function ScoreProgressionChart({ match, summaries, players }: { match: MatchRow; summaries: ReturnType<typeof summarizeInnings>[]; players: PlayerRow[] }) {
  const [activeBalls, setActiveBalls] = useState<number | null>(null);
  const [isGraphExpanded, setIsGraphExpanded] = useState(false);
  const chartRef = useRef<HTMLDivElement>(null);
  const points = scoreProgression(match, summaries);
  const names = new Map(players.map((player) => [player.id, player.name]));
  const teams = [...new Set(points.map((point) => point.team))];
  const selectableBalls = [...new Set(points.map((point) => point.legalBalls))].sort((first, second) => first - second);
  const maxBalls = Math.max(match.overs_per_innings * 6, 1);
  const maxRuns = Math.max(...points.map((point) => point.runs), 1);
  const yStep = maxRuns <= 150 ? 25 : 50;
  const yAxisMax = Math.max(yStep, Math.ceil(maxRuns / yStep) * yStep);
  const yTicks = Array.from({ length: Math.floor(yAxisMax / yStep) + 1 }, (_, index) => index * yStep);
  const wicketEvents = summaries.flatMap((summary) => {
    let runs = 0;
    let legalBalls = 0;
    let wickets = 0;
    return summary.deliveries.flatMap((delivery) => {
      runs += deliveryRuns(delivery);
      if (delivery.is_legal_delivery) legalBalls += 1;
      if (!delivery.is_wicket || !delivery.dismissed_player_id) return [];
      wickets += 1;
      return [{
        id: delivery.id,
        inningsId: summary.innings.id,
        team: teamName(match, summary.innings.batting_team_side),
        batter: names.get(delivery.dismissed_player_id) ?? "Unknown player",
        legalBalls,
        runs,
        score: `${runs}-${wickets}`,
        over: formatOvers(legalBalls),
        dismissal: dismissalText(delivery, names),
      }];
    });
  });
  const width = 320;
  const height = 170;
  const pad = 28;
  const colors = comparisonColors;
  const x = (balls: number) => pad + (balls / maxBalls) * (width - pad * 1.5);
  const y = (runs: number) => height - pad - (runs / yAxisMax) * (height - pad * 1.5);
  const activeLineX = activeBalls === null ? null : x(activeBalls);
  const activeRows = activeBalls === null ? [] : teams.map((team, index) => {
    const teamPoints = points.filter((point) => point.team === team);
    const point = latestProgressionPoint(teamPoints, activeBalls);
    return { team, point, color: colors[index % colors.length] };
  }).filter((row): row is { team: string; point: ScoreProgressionPoint; color: string } => Boolean(row.point));
  const activeOverLabel = activeBalls === null ? "" : formatOvers(activeBalls);
  const tooltipLeft = activeLineX === null ? 50 : Math.min(78, Math.max(22, (activeLineX / width) * 100));

  useEffect(() => {
    if (activeBalls === null) return;
    function dismissOnOutsidePress(event: globalThis.PointerEvent) {
      if (!chartRef.current?.contains(event.target as Node)) setActiveBalls(null);
    }
    document.addEventListener("pointerdown", dismissOnOutsidePress);
    return () => document.removeEventListener("pointerdown", dismissOnOutsidePress);
  }, [activeBalls]);

  useEffect(() => {
    if (!isGraphExpanded) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setIsGraphExpanded(false);
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isGraphExpanded]);

  function updateActivePoint(event: ReactPointerEvent<SVGSVGElement>) {
    if (!selectableBalls.length) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const viewX = ((event.clientX - bounds.left) / bounds.width) * width;
    const plotStart = pad;
    const plotEnd = width - pad * 1.5;
    const rawBalls = ((Math.min(plotEnd, Math.max(plotStart, viewX)) - plotStart) / (plotEnd - plotStart)) * maxBalls;
    setActiveBalls(nearestProgressionBalls(selectableBalls, rawBalls));
  }

  function graphContent(isExpanded = false) {
    return (
      <div ref={isExpanded ? chartRef : undefined} className={`relative w-full ${isExpanded ? "h-[60vh] min-h-80" : "h-52 min-w-72"}`}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Interactive innings score progression graph"
          className={`w-full touch-pan-y select-none ${isExpanded ? "h-full" : "h-48"}`}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            updateActivePoint(event);
          }}
          onPointerMove={updateActivePoint}
          onPointerLeave={(event) => {
            if (event.pointerType === "mouse") setActiveBalls(null);
          }}
        >
          {yTicks.map((tick) => (
            <g key={tick}>
              <line x1={pad} y1={y(tick)} x2={width - 12} y2={y(tick)} stroke={tick === 0 ? "#d6d3d1" : "#e7e5e4"} />
              {tick > 0 && <text x="2" y={y(tick) + 3} fontSize="9" fill="#78716c">{tick}</text>}
            </g>
          ))}
          <line x1={pad} y1={12} x2={pad} y2={height - pad} stroke="#d6d3d1" />
          <text x={pad} y={height - 6} fontSize="10" fill="#78716c">0 ov</text>
          <text x={width - 46} y={height - 6} fontSize="10" fill="#78716c">{match.overs_per_innings} ov</text>
          {teams.map((team, teamIndex) => {
            const teamPoints = points.filter((point) => point.team === team);
            const path = teamPoints.map((point, index) => `${index === 0 ? "M" : "L"}${x(point.legalBalls)},${y(point.runs)}`).join(" ");
            return <path key={team} d={path} fill="none" stroke={colors[teamIndex % colors.length]} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />;
          })}
          {points.map((point, index) => {
            const teamIndex = teams.indexOf(point.team);
            return <circle key={`${point.inningsId}-${point.legalBalls}-${point.runs}-${point.wickets}-${index}`} cx={x(point.legalBalls)} cy={y(point.runs)} r="3" fill={colors[teamIndex % colors.length]} />;
          })}
          {wicketEvents.map((event) => {
            const teamIndex = teams.indexOf(event.team);
            return (
              <g key={event.id}>
                <circle cx={x(event.legalBalls)} cy={y(event.runs)} r="6" fill="#fff" stroke={colors[teamIndex % colors.length]} strokeWidth="2" />
                <text x={x(event.legalBalls)} y={y(event.runs) + 3} textAnchor="middle" fontSize="8" fontWeight="700" fill="#dc2626">w</text>
              </g>
            );
          })}
          {activeLineX !== null && (
            <line x1={activeLineX} y1={12} x2={activeLineX} y2={height - pad} stroke="#57534e" strokeDasharray="4 4" strokeWidth="1.5" />
          )}
          {activeRows.map((row) => (
            <circle key={`active-${row.point.inningsId}`} cx={x(row.point.legalBalls)} cy={y(row.point.runs)} r="5" fill={row.color} stroke="#fff" strokeWidth="2" />
          ))}
        </svg>
        {activeBalls !== null && activeRows.length > 0 && (
          <div
            className="pointer-events-none absolute top-3 z-10 min-w-20 -translate-x-1/2 rounded-md bg-white/75 p-1.5 text-[11px] shadow-sm ring-1 ring-stone-200/70 backdrop-blur-[1px]"
            style={{ left: `${tooltipLeft}%` }}
          >
            <p className="mb-0.5 text-xs font-black text-stone-800">{activeOverLabel} ov</p>
            <div className="space-y-0.5">
              {activeRows.map((row) => (
                <p key={row.team} className="flex items-center justify-between gap-2">
                  <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} aria-label={row.team} title={row.team} />
                  <span className="shrink-0 font-black text-stone-800">{row.point.runs}/{row.point.wickets}</span>
                </p>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  if (points.length <= summaries.length) return <EmptyPanel title="Score graph waiting" text="The progression chart appears after ball-by-ball scoring begins." />;
  return (
    <section className="rounded-lg bg-white p-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-bold">Score progression</h2>
        <button
          type="button"
          onClick={() => setIsGraphExpanded(true)}
          aria-label="Open graph full screen"
          className="grid size-9 place-items-center rounded-full border border-[var(--line)] text-lg font-black text-[var(--brand)]"
        >
          ⛶
        </button>
      </div>
      <div className="mt-3 overflow-x-auto">
        <div ref={chartRef}>{graphContent()}</div>
      </div>
      <p className="mt-1 text-xs text-[var(--muted)]">Tap or drag on the graph to inspect the score at each over or wicket.</p>
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        {teams.map((team, index) => <span key={team} className="flex items-center gap-1"><span className="inline-block size-3 rounded-full" style={{ backgroundColor: colors[index % colors.length] }} />{team}</span>)}
      </div>
      <OverByOverComparisonChart match={match} summaries={summaries} colors={colors} />
      {teams.length === 1 && <p className="mt-3 text-sm text-[var(--muted)]">Only one innings has started, so the comparison will update when the other team bats.</p>}
      <div className="mt-4 rounded-lg border border-[var(--line)] p-3">
        <h3 className="text-sm font-black">Wickets</h3>
        {wicketEvents.length ? (
          <ul className="mt-2 space-y-2 text-sm">
            {wicketEvents.map((event) => <li key={event.id} className="rounded-lg bg-stone-50 p-2"><strong>{event.batter}</strong> out at {event.score} in {event.over} overs <span className="text-[var(--muted)]">({event.team}, {event.dismissal})</span></li>)}
          </ul>
        ) : <p className="mt-2 text-sm text-[var(--muted)]">No wickets yet.</p>}
      </div>
      {isGraphExpanded && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--brand)]">Scoring comparison</p>
              <h2 className="text-xl font-black">Score progression</h2>
            </div>
            <button
              type="button"
              onClick={() => setIsGraphExpanded(false)}
              aria-label="Close full screen graph"
              className="grid size-11 place-items-center rounded-full border border-[var(--line)] text-xl font-black text-[var(--brand)]"
            >
              ×
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--line)] p-2">
            {graphContent(true)}
          </div>
          <p className="mt-2 text-xs text-[var(--muted)]">Tap or drag to inspect each over or wicket. Turn your phone sideways for a wider view.</p>
          <div className="mt-3 flex flex-wrap gap-3 text-xs">
            {teams.map((team, index) => <span key={team} className="flex items-center gap-1"><span className="inline-block size-3 rounded-full" style={{ backgroundColor: colors[index % colors.length] }} />{team}</span>)}
          </div>
        </div>
      )}
    </section>
  );
}

function OverByOverComparisonChart({ match, summaries, colors }: { match: MatchRow; summaries: ReturnType<typeof summarizeInnings>[]; colors: string[] }) {
  const [isExpanded, setIsExpanded] = useState(false);
  const plottedOvers = Math.max(1, Math.ceil(match.overs_per_innings));
  const series = useMemo(() => summaries.filter((summary) => summary.deliveries.length > 0).map((summary, index) => ({
    id: summary.innings.id,
    team: teamName(match, summary.innings.batting_team_side),
    color: colors[index % colors.length],
    overs: new Map(summary.oversBreakdown.map((over) => [over.overNumber, over])),
  })), [colors, match, summaries]);

  const maxOverRuns = Math.max(...series.flatMap((item) => [...item.overs.values()].map((over) => over.runs)), 1);
  const yStep = maxOverRuns <= 12 ? 3 : maxOverRuns <= 25 ? 5 : maxOverRuns <= 50 ? 10 : 25;
  const yAxisMax = Math.max(yStep, Math.ceil(maxOverRuns / yStep) * yStep);
  const yTicks = Array.from({ length: Math.floor(yAxisMax / yStep) + 1 }, (_, index) => index * yStep);
  const plotWidth = Math.max(290, plottedOvers * (series.length > 1 ? 26 : 20));
  const height = 170;
  const axisWidth = 34;
  const padBottom = 28;
  const padTop = 14;
  const plotHeight = height - padTop - padBottom;
  const groupWidth = plotWidth / plottedOvers;
  const barGap = 2;
  const barWidth = Math.max(4, Math.min(9, (groupWidth - 6) / Math.max(1, series.length) - barGap));
  const barsWidth = series.length * barWidth + Math.max(0, series.length - 1) * barGap;
  const xGroup = (overNumber: number) => overNumber * groupWidth + groupWidth / 2;
  const y = (runs: number) => padTop + plotHeight - (runs / yAxisMax) * plotHeight;
  const labelInterval = plottedOvers <= 12 ? 1 : plottedOvers <= 24 ? 2 : 5;

  useEffect(() => {
    if (!isExpanded) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setIsExpanded(false);
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isExpanded]);

  function chartFrame(expanded = false) {
    const chartHeightClass = expanded ? "h-[68vh] min-h-80" : "h-44";
    return (
      <div className={`flex w-full overflow-hidden rounded-md border border-stone-100 bg-white ${chartHeightClass}`}>
        <div className="relative z-10 shrink-0 border-r border-stone-200 bg-white shadow-[4px_0_8px_rgba(255,255,255,0.9)]">
          <svg viewBox={`0 0 ${axisWidth} ${height}`} aria-hidden="true" className="h-full w-9">
            {yTicks.map((tick) => (
              <g key={tick}>
                <line x1={axisWidth - 4} y1={y(tick)} x2={axisWidth} y2={y(tick)} stroke="#d6d3d1" />
                <text x={axisWidth - 7} y={y(tick) + 3} textAnchor="end" fontSize="9" fill="#78716c">{tick}</text>
              </g>
            ))}
            <line x1={axisWidth - 1} y1={padTop} x2={axisWidth - 1} y2={height - padBottom} stroke="#d6d3d1" />
          </svg>
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain">
          <svg
            viewBox={`0 0 ${plotWidth} ${height}`}
            role="img"
            aria-label="Runs per over comparison bar chart"
            className="h-full min-w-full"
            style={{ width: `${plotWidth}px` }}
          >
            {yTicks.map((tick) => (
              <line key={tick} x1={0} y1={y(tick)} x2={plotWidth} y2={y(tick)} stroke={tick === 0 ? "#d6d3d1" : "#e7e5e4"} />
            ))}
            {Array.from({ length: plottedOvers }, (_, overNumber) => {
              const groupCenter = xGroup(overNumber);
              return (
                <g key={overNumber}>
                  {series.map((item, seriesIndex) => {
                    const over = item.overs.get(overNumber);
                    const runs = over?.runs ?? 0;
                    const barHeight = Math.max(0, y(0) - y(runs));
                    const x = groupCenter - barsWidth / 2 + seriesIndex * (barWidth + barGap);
                    const barY = y(runs);
                    return (
                      <g key={item.id}>
                        {runs > 0 && <rect x={x} y={barY} width={barWidth} height={barHeight} rx="1.5" fill={item.color} />}
                        {over && over.wickets > 0 && <circle cx={x + barWidth / 2} cy={Math.max(7, barY - 5)} r="2.6" fill="#fff" stroke="#292524" strokeWidth="1.1" />}
                      </g>
                    );
                  })}
                  {(overNumber + 1) % labelInterval === 0 && <text x={groupCenter} y={height - 8} textAnchor="middle" fontSize="9" fill="#78716c">{overNumber + 1}</text>}
                </g>
              );
            })}
            <text x={0} y={height - 8} fontSize="9" fill="#78716c">Ov</text>
          </svg>
        </div>
      </div>
    );
  }

  if (!series.length) return null;

  return (
    <section className="mt-4 rounded-lg border border-[var(--line)] p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-black">Runs per over</h3>
          <p className="text-xs text-[var(--muted)]">Over-by-over comparison from the currently loaded score data.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="mt-1 flex items-center gap-1 text-[11px] font-bold text-[var(--muted)]"><span className="inline-block size-2 rounded-full border border-stone-700 bg-white" /> wicket</span>
          <button
            type="button"
            onClick={() => setIsExpanded(true)}
            aria-label="Open runs per over chart full screen"
            className="grid size-8 place-items-center rounded-full border border-[var(--line)] text-base font-black text-[var(--brand)]"
          >
            ⛶
          </button>
        </div>
      </div>
      <div className="mt-3">{chartFrame()}</div>
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        {series.map((item) => <span key={item.id} className="flex items-center gap-1"><span className="inline-block size-3 rounded-sm" style={{ backgroundColor: item.color }} />{item.team}</span>)}
      </div>
      {isExpanded && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-[var(--brand)]">Over-by-over comparison</p>
              <h2 className="text-xl font-black">Runs per over</h2>
            </div>
            <button
              type="button"
              onClick={() => setIsExpanded(false)}
              aria-label="Close full screen runs per over chart"
              className="grid size-11 place-items-center rounded-full border border-[var(--line)] text-xl font-black text-[var(--brand)]"
            >
              ×
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--line)] p-2">
            {chartFrame(true)}
          </div>
          <p className="mt-2 text-xs text-[var(--muted)]">Swipe horizontally to compare overs. The runs axis stays fixed while the bars move.</p>
          <div className="mt-3 flex flex-wrap gap-3 text-xs">
            {series.map((item) => <span key={item.id} className="flex items-center gap-1"><span className="inline-block size-3 rounded-sm" style={{ backgroundColor: item.color }} />{item.team}</span>)}
            <span className="flex items-center gap-1 text-[var(--muted)]"><span className="inline-block size-2 rounded-full border border-stone-700 bg-white" /> wicket</span>
          </div>
        </div>
      )}
    </section>
  );
}

function nearestProgressionBalls(options: number[], rawBalls: number) {
  return options.reduce((nearest, current) => Math.abs(current - rawBalls) < Math.abs(nearest - rawBalls) ? current : nearest, options[0] ?? 0);
}

function latestProgressionPoint(points: ScoreProgressionPoint[], legalBalls: number) {
  return points.reduce<ScoreProgressionPoint | null>((latest, point) => point.legalBalls <= legalBalls ? point : latest, points[0] ?? null);
}

function SmallMatchMetric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-white/10 p-2"><p className="font-black">{value}</p><p className="text-[10px] uppercase tracking-[0.08em] opacity-80">{label}</p></div>;
}

function deliveryExtraType(delivery: DeliveryRow): ExtraType {
  if (delivery.no_ball_runs > 0) return "no_ball";
  if (delivery.wide_runs > 0) return "wide";
  if (delivery.bye_runs > 0) return "bye";
  if (delivery.leg_bye_runs > 0) return "leg_bye";
  return "";
}

function deliveryExtraRuns(delivery: DeliveryRow) {
  if (delivery.no_ball_runs > 0) return 1;
  return delivery.wide_runs || delivery.no_ball_runs || delivery.bye_runs || delivery.leg_bye_runs || 0;
}

function deliveryPrimaryRuns(delivery: DeliveryRow) {
  if (delivery.no_ball_runs > 0) {
    return delivery.batter_runs || delivery.bye_runs || delivery.leg_bye_runs || Math.max(0, delivery.no_ball_runs - 1);
  }
  return delivery.batter_runs;
}

function deliveryNoBallRunsSource(delivery: DeliveryRow): NoBallRunsSource {
  if (delivery.no_ball_runs <= 0) return "bat";
  if (delivery.bye_runs > 0) return "bye";
  if (delivery.leg_bye_runs > 0) return "leg_bye";
  return "bat";
}

function isEditableDismissal(value: string | null): value is EditableDismissal {
  return value === "bowled" || value === "caught" || value === "lbw" || value === "run_out" || value === "stumped" || value === "hit_wicket" || value === "retired_hurt";
}

function NoBallRunsSourceControl({ value, onChange }: { value: NoBallRunsSource; onChange: (value: NoBallRunsSource) => void }) {
  const options: { value: NoBallRunsSource; label: string }[] = [
    { value: "bat", label: "Off bat" },
    { value: "bye", label: "Byes" },
    { value: "leg_bye", label: "Leg byes" },
  ];
  return (
    <div className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
      <div className="grid grid-cols-3 gap-2">
        {options.map((option) => (
          <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)} className={`min-h-9 rounded-lg px-2 text-xs font-black ${value === option.value ? "bg-[var(--brand)] text-white" : "bg-white text-amber-950"}`}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function PlayerSelect({ label, value, rows, names, onChange, disabled = false, allowEmpty = false, emptyLabel = "Choose player" }: { label: string; value: string; rows: SquadRow[]; names: Map<string, string>; onChange: (value: string) => void; disabled?: boolean; allowEmpty?: boolean; emptyLabel?: string }) {
  return <label className="block text-sm font-semibold">{label}<select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal disabled:bg-stone-100 disabled:text-[var(--muted)]">{(allowEmpty || !value) && <option value="">{emptyLabel}</option>}{rows.length ? rows.map((row) => <option key={row.player_id} value={row.player_id}>{names.get(row.player_id) ?? "Unknown player"}</option>) : !allowEmpty && <option value="">No eligible players</option>}</select></label>;
}

function rowsForSide(squads: SquadRow[], match: MatchRow, side: "a" | "b") {
  const rows = squads.filter((row) => row.team_side === side).sort((first, second) => first.sort_order - second.sort_order);
  if (match.joker_enabled && match.joker_player_id && !rows.some((row) => row.player_id === match.joker_player_id)) {
    return [...rows, { match_id: match.id, player_id: match.joker_player_id, team_side: side, is_captain: false, sort_order: Number.MAX_SAFE_INTEGER }];
  }
  return rows;
}

function rowsForOppositeSide(squads: SquadRow[], match: MatchRow, battingSide: "a" | "b") {
  return rowsForSide(squads, match, oppositeSide(battingSide));
}

function isJoker(match: MatchRow, playerId: string) {
  return Boolean(match.joker_enabled && match.joker_player_id === playerId);
}

function FigureTable({ title, columns, rows }: { title: string; columns: string[]; rows: (string | number)[][] }) {
  return <section className="overflow-x-auto rounded-lg bg-white p-4"><h2 className="mb-3 font-bold">{title}</h2><table className="w-full min-w-[520px] text-left text-sm"><thead><tr className="border-b border-[var(--line)] text-[var(--muted)]">{columns.map((column) => <th key={column} className="py-2 pr-3 font-bold">{column}</th>)}</tr></thead><tbody>{rows.length ? rows.map((row, index) => <tr key={index} className="border-b border-[var(--line)] last:border-0">{row.map((cell, cellIndex) => <td key={cellIndex} className="py-2 pr-3">{cell}</td>)}</tr>) : <tr><td colSpan={columns.length} className="py-4 text-[var(--muted)]">No data yet.</td></tr>}</tbody></table></section>;
}

function OverBreakdown({ overs }: { overs: { overNumber: number; labels: string[]; runs: number; wickets: number; scoreAfterOver: string }[] }) {
  return <section className="rounded-lg bg-white p-4"><h2 className="font-bold">Overs</h2><div className="mt-3 space-y-3">{overs.length ? overs.map((over) => <div key={over.overNumber} className="rounded-lg border border-[var(--line)] p-3"><div className="mb-2 flex items-center justify-between text-sm"><strong>Over {over.overNumber + 1}</strong><span>{over.runs} runs - {over.scoreAfterOver}</span></div><div className="flex flex-wrap gap-2">{over.labels.map((label, index) => <span key={`${label}-${index}`} className="grid size-9 place-items-center rounded-full border border-emerald-200 bg-emerald-50 text-sm font-bold text-[var(--brand)]">{label}</span>)}</div></div>) : <p className="text-sm text-[var(--muted)]">No overs yet.</p>}</div></section>;
}

function ListPanel({ title, items, empty }: { title: string; items: string[]; empty: string }) {
  return <section className="rounded-lg bg-white p-4"><h2 className="font-bold">{title}</h2><ul className="mt-3 space-y-2 text-sm">{items.length ? items.map((item) => <li key={item} className="rounded-lg bg-stone-50 p-2">{item}</li>) : <li className="text-[var(--muted)]">{empty}</li>}</ul></section>;
}

function EmptyPanel({ title, text }: { title: string; text: string }) {
  return <div className="rounded-lg border border-dashed border-[var(--line)] bg-white p-6 text-center"><p className="font-bold">{title}</p><p className="mt-2 text-sm text-[var(--muted)]">{text}</p></div>;
}

function MiniMetric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-white/10 p-3"><p className="font-bold">{value}</p><p className="text-xs text-emerald-50">{label}</p></div>;
}

function CriticalMatchMetric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded-lg bg-white/15 p-2"><p className="text-2xl font-black leading-none">{value}</p><p className="mt-1 text-[10px] font-bold uppercase tracking-[0.08em] opacity-80">{label}</p></div>;
}

function InfoItem({ label, value }: { label: string; value: string | number }) {
  return <div><dt className="text-xs font-bold uppercase tracking-[0.12em] text-[var(--muted)]">{label}</dt><dd className="mt-1 font-semibold capitalize">{value}</dd></div>;
}

function StatusPill({ status }: { status: MatchRow["status"] }) {
  const label = status === "live" ? "Live" : status === "completed" ? "Completed" : "Upcoming";
  return <span className={`rounded-full px-3 py-1 text-xs font-bold ${status === "live" ? "bg-red-50 text-red-700" : status === "completed" ? "bg-stone-100 text-stone-600" : "bg-emerald-50 text-[var(--brand)]"}`}>{label}</span>;
}

function ordinal(value: number) {
  return value === 1 ? "1st" : value === 2 ? "2nd" : value === 3 ? "3rd" : `${value}th`;
}

function inningsLabel(innings: InningsRow) {
  return innings.innings_kind === "super_over" ? `Super Over ${innings.super_over_round ?? ""}`.trim() : `${ordinal(innings.innings_number)} innings${innings.is_declared ? " (declared)" : ""}`;
}

function formatDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function oppositeSide(side: "a" | "b") {
  return side === "a" ? "b" : "a";
}

function isCorrectionsReady(match: MatchRow, summaries: ReturnType<typeof summarizeInnings>[]) {
  const hasLiveInnings = summaries.some((summary) => summary.innings.status === "in_progress");
  const secondInningsCompleted = summaries.some((summary) => summary.innings.innings_number === 2 && summary.innings.status === "completed");
  return !hasLiveInnings && (match.status === "completed" || Boolean(match.winner) || secondInningsCompleted);
}
