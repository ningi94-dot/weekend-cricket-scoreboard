"use client";

import Link from "next/link";
import { FormEvent, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { EmptyState } from "@/components/ui/empty-state";
import { loadPlayerComparisonData, type PlayerComparisonData } from "@/lib/cricket/player-comparison-data";
import { calculatePlayerComparison, type ComparisonScope } from "@/lib/cricket/player-comparison";
import { formatRate, type PlayerRow } from "@/lib/cricket/stats";

type ComparisonStats = ReturnType<typeof calculatePlayerComparison>;
type Category = "overview" | "batting" | "bowling" | "fielding";
type ComparisonValue = { display: string | number; value: number | null };
type ComparisonRow = { label: string; first: ComparisonValue; second: ComparisonValue; lowerIsBetter?: boolean };

const categories: { id: Category; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "batting", label: "Batting" },
  { id: "bowling", label: "Bowling" },
  { id: "fielding", label: "Fielding" },
];

export function PlayerComparisonClient() {
  const searchParams = useSearchParams();
  const requestedPlayerId = searchParams.get("a");
  const [isCaptain, setIsCaptain] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [data, setData] = useState<PlayerComparisonData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [firstPlayerId, setFirstPlayerId] = useState("");
  const [secondPlayerId, setSecondPlayerId] = useState("");
  const [scope, setScope] = useState<ComparisonScope>("career");
  const [tournamentId, setTournamentId] = useState("");
  const [includeCasual, setIncludeCasual] = useState(false);
  const [category, setCategory] = useState<Category>("overview");

  useEffect(() => {
    fetch("/api/captain/me", { credentials: "include" })
      .then((response) => response.json())
      .then((body) => setIsCaptain(Boolean(body?.isCaptain)))
      .catch(() => setIsCaptain(false));
  }, []);

  useEffect(() => {
    if (!isCaptain) return;
    let isActive = true;
    loadPlayerComparisonData()
      .then((loaded) => {
        if (!isActive) return;
        setData(loaded);
        const requested = loaded.players.find((player) => player.id === requestedPlayerId)?.id;
        const first = requested ?? loaded.players[0]?.id ?? "";
        setFirstPlayerId(first);
        setSecondPlayerId(loaded.players.find((player) => player.id !== first)?.id ?? "");
        setTournamentId(loaded.tournaments[0]?.id ?? "");
      })
      .catch((error) => { if (isActive) setMessage(error instanceof Error ? error.message : "Unable to load player comparison."); })
      .finally(() => { if (isActive) setIsLoading(false); });
    return () => { isActive = false; };
  }, [isCaptain, requestedPlayerId]);

  const options = useMemo(() => ({ scope, tournamentId: tournamentId || null, includeCasual }), [scope, tournamentId, includeCasual]);
  const firstStats = useMemo(() => data && firstPlayerId ? calculatePlayerComparison(firstPlayerId, data, options) : null, [data, firstPlayerId, options]);
  const secondStats = useMemo(() => data && secondPlayerId ? calculatePlayerComparison(secondPlayerId, data, options) : null, [data, secondPlayerId, options]);
  const firstPlayer = data?.players.find((player) => player.id === firstPlayerId) ?? null;
  const secondPlayer = data?.players.find((player) => player.id === secondPlayerId) ?? null;
  const rows = firstStats && secondStats ? withoutMissingMatchData(categoryRows(category, firstStats, secondStats), firstStats.matches, secondStats.matches) : [];

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!password || isLoggingIn) return;
    setIsLoggingIn(true);
    setMessage("");
    const response = await fetch("/api/captain/login", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) });
    const body = await response.json().catch(() => null);
    setIsLoggingIn(false);
    if (!response.ok) {
      setMessage(body?.message ?? "Unable to verify captain password.");
      return;
    }
    setPassword("");
    setIsCaptain(true);
  }

  if (isCaptain === null) return <p className="text-sm text-[var(--muted)]">Checking captain access...</p>;
  if (!isCaptain) {
    return (
      <section className="space-y-4">
        <Link href="/players" className="text-sm font-bold text-[var(--brand)]">Back to players</Link>
        <form onSubmit={(event) => void login(event)} className="rounded-lg bg-white p-5 shadow-sm">
          <h1 className="text-xl font-black">Player comparison</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">Captain login is required.</p>
          {message && <p className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}
          <label className="mt-4 block text-sm font-bold">Captain password
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] px-3 font-normal" />
          </label>
          <button disabled={!password || isLoggingIn} className="mt-4 min-h-11 w-full rounded-lg bg-[var(--brand)] text-sm font-black text-white disabled:opacity-50">{isLoggingIn ? "Logging in..." : "Login"}</button>
        </form>
      </section>
    );
  }
  if (isLoading) return <p className="text-sm text-[var(--muted)]">Loading player comparison...</p>;
  if (!data) return <EmptyState title="Unable to load comparison" description={message || "Try opening the comparison again."} />;
  if (data.players.length < 2) return <EmptyState title="Two players required" description="Add at least two players before creating a comparison." />;

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <Link href="/players" className="text-sm font-bold text-[var(--brand)]">Back to players</Link>
        <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--brand)]">Captain view</p>
      </div>
      <header>
        <h1 className="text-2xl font-black">Compare players</h1>
      </header>
      {message && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{message}</p>}

      <section className="rounded-lg border border-[var(--line)] bg-white p-3">
        <div className="grid grid-cols-2 gap-2">
          <PlayerPicker label="Player A" value={firstPlayerId} players={data.players.filter((player) => player.id !== secondPlayerId)} onChange={setFirstPlayerId} />
          <PlayerPicker label="Player B" value={secondPlayerId} players={data.players.filter((player) => player.id !== firstPlayerId)} onChange={setSecondPlayerId} />
        </div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {(["career", "tournament", "recent"] as const).map((item) => <button key={item} type="button" onClick={() => setScope(item)} className={`min-h-9 rounded-lg px-2 text-xs font-black ${scope === item ? "bg-[var(--brand)] text-white" : "bg-stone-100 text-stone-700"}`}>{item === "recent" ? "Last 5" : item[0].toUpperCase() + item.slice(1)}</button>)}
        </div>
        {scope === "tournament" && (
          <label className="mt-3 block text-sm font-bold">Tournament
            <select value={tournamentId} onChange={(event) => setTournamentId(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-3 font-normal">
              {data.tournaments.map((tournament) => <option key={tournament.id} value={tournament.id}>{tournament.name}</option>)}
            </select>
          </label>
        )}
        {scope !== "tournament" && <label className="mt-3 flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={includeCasual} onChange={(event) => setIncludeCasual(event.target.checked)} /> Include casual matches</label>}
      </section>

      <div className="grid grid-cols-2 gap-3">
        <PlayerHeading player={firstPlayer} matchCount={firstStats?.matches ?? 0} />
        <PlayerHeading player={secondPlayer} matchCount={secondStats?.matches ?? 0} />
      </div>

      <div className="flex gap-2 overflow-x-auto border-b border-[var(--line)] pb-2">
        {categories.map((item) => <button key={item.id} type="button" onClick={() => setCategory(item.id)} className={`min-h-9 shrink-0 rounded-lg px-3 text-sm font-bold ${category === item.id ? "bg-[var(--brand)] text-white" : "bg-white text-[var(--muted)]"}`}>{item.label}</button>)}
      </div>

      <section className="overflow-hidden rounded-lg border border-[var(--line)] bg-white">
        <div className="grid grid-cols-[42%_29%_29%] bg-stone-50 px-2 py-2 text-[10px] font-black uppercase tracking-wide text-[var(--muted)]">
          <span>Statistic</span><span className="truncate text-center">{firstPlayer?.name}</span><span className="truncate text-center">{secondPlayer?.name}</span>
        </div>
        {rows.map((row) => {
          const better = betterSide(row);
          return <div key={row.label} className="grid min-h-12 grid-cols-[42%_29%_29%] items-center border-t border-[var(--line)] px-2 text-sm"><span className="pr-2 text-xs font-semibold text-stone-700">{row.label}</span><StatValue value={row.first.display} highlighted={better === "first"} /><StatValue value={row.second.display} highlighted={better === "second"} /></div>;
        })}
      </section>
    </section>
  );
}

function PlayerPicker({ label, value, players, onChange }: { label: string; value: string; players: PlayerRow[]; onChange: (value: string) => void }) {
  return <label className="block text-xs font-black text-stone-700">{label}<select value={value} onChange={(event) => onChange(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-white px-2 text-sm font-normal"><option value="">Select</option>{players.map((player) => <option key={player.id} value={player.id}>{player.name}{player.is_active ? "" : " (Inactive)"}</option>)}</select></label>;
}

function PlayerHeading({ player, matchCount }: { player: PlayerRow | null; matchCount: number }) {
  return <div className="rounded-lg bg-white p-3 text-center shadow-sm"><span className="mx-auto grid size-12 place-items-center rounded-full bg-emerald-100 text-sm font-black text-[var(--brand-dark)]">{player ? initials(player.name) : "-"}</span><p className="mt-2 truncate text-sm font-black">{player?.name ?? "Select player"}</p>{player && !player.is_active && <p className="text-[10px] font-bold text-amber-700">Inactive</p>}<p className="text-xs text-[var(--muted)]">{matchCount ? `${matchCount} match${matchCount === 1 ? "" : "es"}` : "No matches"}</p></div>;
}

function StatValue({ value, highlighted }: { value: string | number; highlighted: boolean }) {
  return <span className={`mx-auto min-w-14 rounded-lg px-2 py-1 text-center font-black ${highlighted ? "bg-emerald-100 text-[var(--brand-dark)]" : "text-stone-900"}`}>{value}</span>;
}

function categoryRows(category: Category, first: ComparisonStats, second: ComparisonStats): ComparisonRow[] {
  const row = (label: string, firstDisplay: string | number, firstValue: number | null, secondDisplay: string | number, secondValue: number | null, lowerIsBetter = false): ComparisonRow => ({ label, first: { display: firstDisplay, value: firstValue }, second: { display: secondDisplay, value: secondValue }, lowerIsBetter });
  if (category === "overview") return [
    row("Matches", first.matches, first.matches, second.matches, second.matches),
    row("Wins", first.wins, first.wins, second.wins, second.wins),
    row("Captain wins", first.captainWins, first.captainWins, second.captainWins, second.captainWins),
    row("Man of the Match", first.playerOfMatchAwards, first.playerOfMatchAwards, second.playerOfMatchAwards, second.playerOfMatchAwards),
  ];
  if (category === "batting") return [
    row("Innings", first.battingInnings, first.battingInnings, second.battingInnings, second.battingInnings),
    row("Runs", first.runs, first.runs, second.runs, second.runs),
    row("Highest score", highScore(first), first.highestScore.runs, highScore(second), second.highestScore.runs),
    row("Average", formatRate(first.battingAverage), first.battingAverage, formatRate(second.battingAverage), second.battingAverage),
    row("Strike rate", formatRate(first.strikeRate), first.strikeRate, formatRate(second.strikeRate), second.strikeRate),
    row("Fours", first.fours, first.fours, second.fours, second.fours),
    row("Sixes", first.sixes, first.sixes, second.sixes, second.sixes),
  ];
  if (category === "bowling") return [
    row("Innings", first.bowlingInnings, first.bowlingInnings, second.bowlingInnings, second.bowlingInnings),
    row("Wickets", first.wickets, first.wickets, second.wickets, second.wickets),
    row("Best bowling", bestBowling(first), bestBowlingValue(first), bestBowling(second), bestBowlingValue(second)),
    row("Avg overs / match", formatRate(first.averageOversPerMatch), first.averageOversPerMatch, formatRate(second.averageOversPerMatch), second.averageOversPerMatch),
    row("Maidens", first.maidens, first.maidens, second.maidens, second.maidens),
    row("Economy", formatRate(first.economy), first.economy, formatRate(second.economy), second.economy, true),
  ];
  return [
    row("Catches", first.catches, first.catches, second.catches, second.catches),
    row("Keeper catches", first.keeperCatches, first.keeperCatches, second.keeperCatches, second.keeperCatches),
    row("Fielder catches", first.fielderCatches, first.fielderCatches, second.fielderCatches, second.fielderCatches),
    row("Run-outs", first.runOuts, first.runOuts, second.runOuts, second.runOuts),
    row("Stumpings", first.stumpings, first.stumpings, second.stumpings, second.stumpings),
    row("Dropped catches", first.droppedCatches, first.droppedCatches, second.droppedCatches, second.droppedCatches, true),
  ];
}

function betterSide(row: ComparisonRow): "first" | "second" | null {
  if (row.first.value === null || row.second.value === null || row.first.value === row.second.value) return null;
  const firstBetter = row.lowerIsBetter ? row.first.value < row.second.value : row.first.value > row.second.value;
  return firstBetter ? "first" : "second";
}

function withoutMissingMatchData(rows: ComparisonRow[], firstMatches: number, secondMatches: number) {
  return rows.map((row) => ({
    ...row,
    first: firstMatches ? row.first : { display: "—", value: null },
    second: secondMatches ? row.second : { display: "—", value: null },
  }));
}

function highScore(stats: ComparisonStats) {
  return `${stats.highestScore.runs}${stats.highestScore.notOut ? "*" : ""}`;
}

function bestBowling(stats: ComparisonStats) {
  return stats.bestBowling ? `${stats.bestBowling.wickets}-${stats.bestBowling.runs}` : "-";
}

function bestBowlingValue(stats: ComparisonStats) {
  return stats.bestBowling ? stats.bestBowling.wickets * 10_000 - stats.bestBowling.runs : null;
}

function initials(name: string) {
  return name.split(" ").filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
}
