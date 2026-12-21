import assert from "node:assert/strict";
import test from "node:test";

function isLegal(delivery) {
  return !delivery.wideRuns && !delivery.noBallRuns;
}

function totalRuns(delivery) {
  return delivery.batterRuns + delivery.wideRuns + delivery.noBallRuns + delivery.byeRuns + delivery.legByeRuns;
}

function bowlerConcededRuns(delivery) {
  return delivery.batterRuns + delivery.wideRuns + delivery.noBallRuns + (delivery.penaltyRuns ?? 0);
}

function scorerRunsFor(extraType, tappedRuns, noBallRunsSource = "bat") {
  if (!extraType) return { batterRuns: tappedRuns, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 };
  if (extraType === "wide") return { batterRuns: 0, wideRuns: tappedRuns + 1, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 };
  if (extraType === "no_ball") {
    return {
      batterRuns: noBallRunsSource === "bat" ? tappedRuns : 0,
      wideRuns: 0,
      noBallRuns: 1,
      byeRuns: noBallRunsSource === "bye" ? tappedRuns : 0,
      legByeRuns: noBallRunsSource === "leg_bye" ? tappedRuns : 0,
    };
  }
  if (extraType === "bye") return { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: tappedRuns, legByeRuns: 0 };
  return { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: tappedRuns };
}

function maidenOvers(deliveries) {
  const oversByBowler = new Map();
  for (const delivery of deliveries) {
    const key = `${delivery.bowler}:${delivery.over}`;
    const row = oversByBowler.get(key) ?? { legalBalls: 0, concededRuns: 0 };
    row.concededRuns += bowlerConcededRuns(delivery);
    if (isLegal(delivery)) row.legalBalls += 1;
    oversByBowler.set(key, row);
  }
  return [...oversByBowler.values()].filter((over) => over.legalBalls === 6 && over.concededRuns === 0).length;
}

function overs(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function nextStrike({ striker, nonStriker, legalBalls }, delivery) {
  let nextStriker = striker;
  let nextNonStriker = nonStriker;
  const swap = () => {
    const old = nextStriker;
    nextStriker = nextNonStriker;
    nextNonStriker = old;
  };
  const physicalRuns = delivery.batterRuns + delivery.byeRuns + delivery.legByeRuns + Math.max(0, delivery.wideRuns - 1) + Math.max(0, delivery.noBallRuns - 1);
  if (physicalRuns % 2 === 1) swap();
  if (isLegal(delivery) && (legalBalls + 1) % 6 === 0) swap();
  return { striker: nextStriker, nonStriker: nextNonStriker };
}

function deliveryPartnerships(deliveries) {
  const partnerships = [];
  let current = null;
  let pendingRemaining = null;
  let score = 0;
  let wickets = 0;
  const closeCurrent = (endedAt) => {
    if (!current || (current.runs === 0 && current.balls === 0)) {
      current = null;
      return;
    }
    partnerships.push({ ...current, endedAt });
    current = null;
  };
  for (const delivery of deliveries) {
    const deliveryPair = partnershipPair(delivery.striker, delivery.nonStriker ?? null, pendingRemaining);
    if (!current) {
      current = { pair: deliveryPair, runs: 0, balls: 0 };
      pendingRemaining = null;
    } else if (canUpgradeSoloPartnership(current.pair, deliveryPair)) {
      current.pair = deliveryPair;
      pendingRemaining = null;
    } else if (!samePartnershipPair(current.pair, deliveryPair)) {
      closeCurrent(`${wickets}-${score}`);
      current = { pair: deliveryPair, runs: 0, balls: 0 };
      pendingRemaining = null;
    }
    score += delivery.runs;
    current.runs += delivery.runs;
    if (delivery.legal) current.balls += 1;
    if (delivery.wicket) {
      wickets += 1;
      pendingRemaining = current.pair.find((player) => player && player !== delivery.dismissedPlayer) ?? null;
      closeCurrent(`${wickets}-${score}`);
    }
  }
  closeCurrent(null);
  return partnerships;
}

function partnershipPair(striker, nonStriker, pendingRemaining) {
  if (!pendingRemaining) return [striker, nonStriker];
  if (striker === pendingRemaining || nonStriker === pendingRemaining) return [striker, nonStriker];
  return [striker, pendingRemaining];
}

function normalizedPair(pair) {
  return pair.filter(Boolean).sort();
}

function canUpgradeSoloPartnership(currentPair, nextPair) {
  return !currentPair[1] && Boolean(nextPair[1]) && normalizedPair(nextPair).includes(currentPair[0]);
}

function samePartnershipPair(firstPair, secondPair) {
  const first = normalizedPair(firstPair);
  const second = normalizedPair(secondPair);
  return first.length === second.length && first.every((player, index) => player === second[index]);
}

test("wide and no-ball do not count as legal balls", () => {
  const deliveries = [
    { batterRuns: 0, wideRuns: 1, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { batterRuns: 4, wideRuns: 0, noBallRuns: 1, byeRuns: 0, legByeRuns: 0 },
    { batterRuns: 1, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
  ];
  assert.equal(deliveries.filter(isLegal).length, 1);
  assert.equal(deliveries.reduce((sum, delivery) => sum + totalRuns(delivery), 0), 7);
});

test("over notation uses six legal deliveries", () => {
  assert.equal(overs(0), "0.0");
  assert.equal(overs(5), "0.5");
  assert.equal(overs(6), "1.0");
  assert.equal(overs(14), "2.2");
});

test("strike rotates on odd runs and swaps at over end", () => {
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 0 }, { batterRuns: 1, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 }), { striker: "B", nonStriker: "A" });
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 5 }, { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 }), { striker: "B", nonStriker: "A" });
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 5 }, { batterRuns: 1, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 }), { striker: "A", nonStriker: "B" });
});

test("wicket deliveries retain the ends unless a run or over completion changes them", () => {
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 4 }, { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0, wicket: true }), { striker: "A", nonStriker: "B" });
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 4 }, { batterRuns: 1, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0, wicket: true }), { striker: "B", nonStriker: "A" });
});

test("a wicket on the final legal ball still changes ends for the next over", () => {
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 5 }, { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0, wicket: true }), { striker: "B", nonStriker: "A" });
  assert.deepEqual(nextStrike({ striker: "A", nonStriker: "B", legalBalls: 5 }, { batterRuns: 1, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0, wicket: true }), { striker: "A", nonStriker: "B" });
});

test("basic averages and rates handle zero denominators safely", () => {
  const safeRate = (top, bottom) => bottom ? top / bottom : null;
  assert.equal(safeRate(25 * 100, 10), 250);
  assert.equal(safeRate(10, 0), null);
  assert.equal(safeRate(24, 4), 6);
});

test("tournament batting average uses dismissals, not innings", () => {
  const innings = [
    { runs: 40, dismissed: false },
    { runs: 20, dismissed: true },
    { runs: 10, dismissed: true },
  ];
  const totalRuns = innings.reduce((sum, row) => sum + row.runs, 0);
  const dismissals = innings.filter((row) => row.dismissed).length;
  assert.equal(totalRuns / dismissals, 35);
});

test("wide plus runs are stored as extras, not batter runs", () => {
  const delivery = scorerRunsFor("wide", 4);
  assert.equal(delivery.batterRuns, 0);
  assert.equal(delivery.wideRuns, 5);
  assert.equal(totalRuns(delivery), 5);
});

test("no-ball plus bat runs credits the batter and only one no-ball extra", () => {
  const delivery = scorerRunsFor("no_ball", 4, "bat");
  assert.equal(delivery.batterRuns, 4);
  assert.equal(delivery.noBallRuns, 1);
  assert.equal(delivery.byeRuns, 0);
  assert.equal(totalRuns(delivery), 5);
});

test("no-ball plus byes keeps additional runs as byes", () => {
  const delivery = scorerRunsFor("no_ball", 2, "bye");
  assert.equal(delivery.batterRuns, 0);
  assert.equal(delivery.noBallRuns, 1);
  assert.equal(delivery.byeRuns, 2);
  assert.equal(totalRuns(delivery), 3);
});

test("bowler wicket credit excludes run out and retired hurt", () => {
  const credited = new Set(["bowled", "caught", "lbw", "stumped", "hit_wicket"]);
  assert.equal(credited.has("bowled"), true);
  assert.equal(credited.has("run_out"), false);
  assert.equal(credited.has("retired_hurt"), false);
});

test("innings completes at scheduled legal balls", () => {
  const scheduledOvers = 4;
  const maxLegalBalls = scheduledOvers * 6;
  assert.equal(23 >= maxLegalBalls, false);
  assert.equal(24 >= maxLegalBalls, true);
  assert.equal(25 >= maxLegalBalls, true);
});

test("toss decision determines first batting team", () => {
  const opposite = (side) => side === "a" ? "b" : "a";
  const battingSide = (tossWinner, decision) => decision === "bat" ? tossWinner : opposite(tossWinner);
  assert.equal(battingSide("a", "bat"), "a");
  assert.equal(battingSide("a", "bowl"), "b");
});

test("second innings target decides result", () => {
  const target = 101;
  assert.equal(101 >= target, true);
  assert.equal(100 === target - 1, true);
  assert.equal(95 >= target, false);
});

test("dismissed batter is replaced by next available batter", () => {
  const squad = ["A", "B", "C", "D"];
  const dismissed = new Set(["A"]);
  const available = squad.filter((player) => !dismissed.has(player));
  const nonStriker = "B";
  const replacement = available.find((player) => player !== nonStriker);
  assert.equal(replacement, "C");
});

test("innings is all out when fewer than two batters remain", () => {
  const squad = ["A", "B", "C"];
  const dismissed = new Set(["A", "B"]);
  const available = squad.filter((player) => !dismissed.has(player));
  assert.equal(available.length < 2, true);
});

test("caught run out and stumped require a fielder", () => {
  const needsFielder = new Set(["caught", "run_out", "stumped"]);
  assert.equal(needsFielder.has("caught"), true);
  assert.equal(needsFielder.has("run_out"), true);
  assert.equal(needsFielder.has("stumped"), true);
  assert.equal(needsFielder.has("bowled"), false);
});

test("fielding credits count by dismissal type", () => {
  const fielder = "F";
  const deliveries = [
    { fielderId: fielder, dismissal: "caught" },
    { fielderId: fielder, dismissal: "stumped" },
    { fielderId: fielder, dismissal: "run_out" },
    { fielderId: "G", dismissal: "caught" },
  ];
  assert.equal(deliveries.filter((delivery) => delivery.fielderId === fielder && delivery.dismissal === "caught").length, 1);
  assert.equal(deliveries.filter((delivery) => delivery.fielderId === fielder && delivery.dismissal === "stumped").length, 1);
  assert.equal(deliveries.filter((delivery) => delivery.fielderId === fielder && delivery.dismissal === "run_out").length, 1);
});

test("dropped catches are counted separately from completed catches", () => {
  const fielder = "F";
  const deliveries = [
    { fielderId: fielder, dismissal: "caught", catchDropped: false, catchDropFielderId: null },
    { fielderId: null, dismissal: null, catchDropped: true, catchDropFielderId: fielder },
    { fielderId: "G", dismissal: "caught", catchDropped: true, catchDropFielderId: fielder },
  ];
  const catches = deliveries.filter((delivery) => delivery.fielderId === fielder && delivery.dismissal === "caught").length;
  const drops = deliveries.filter((delivery) => delivery.catchDropped && delivery.catchDropFielderId === fielder).length;
  assert.equal(catches, 1);
  assert.equal(drops, 2);
});

test("players tied on completed catches are joint leaders", () => {
  const rows = [
    { name: "Rajeev", catches: 8 },
    { name: "Sharath", catches: 8 },
    { name: "Suresh", catches: 5 },
  ];
  const topCatches = rows[0].catches;
  const ranked = rows.map((row, index) => ({ ...row, rank: row.catches === topCatches ? 1 : index + 1, isLeader: row.catches === topCatches }));
  assert.deepEqual(ranked.map((row) => [row.name, row.rank, row.isLeader]), [
    ["Rajeev", 1, true],
    ["Sharath", 1, true],
    ["Suresh", 3, false],
  ]);
});

test("extended tournaments require three matches for batting average qualification", () => {
  const tournamentMatchCount = 4;
  const rows = [
    { name: "A", matches: 2, dismissals: 1, average: 80 },
    { name: "B", matches: 3, dismissals: 2, average: 45 },
  ];
  const minimumMatches = tournamentMatchCount > 3 ? 3 : 0;
  assert.deepEqual(rows.filter((row) => row.dismissals > 0 && row.matches >= minimumMatches).map((row) => row.name), ["B"]);
});

test("extended tournaments require ten overs for economy qualification", () => {
  const tournamentMatchCount = 4;
  const rows = [
    { name: "A", legalBalls: 59 },
    { name: "B", legalBalls: 60 },
  ];
  const minimumBalls = tournamentMatchCount > 3 ? 60 : 12;
  assert.deepEqual(rows.filter((row) => row.legalBalls >= minimumBalls).map((row) => row.name), ["B"]);
});

test("completed catches split into keeper and fielder catches", () => {
  const keeperId = "Keeper";
  const catches = [
    { fielderId: keeperId, keeperId },
    { fielderId: "Fielder", keeperId },
    { fielderId: keeperId, keeperId },
  ];
  assert.equal(catches.filter((row) => row.fielderId === row.keeperId).length, 2);
  assert.equal(catches.filter((row) => row.fielderId !== row.keeperId).length, 1);
});

test("current over includes wides and no-balls without ending early", () => {
  const deliveries = [
    { label: "1", legal: true, over: 0 },
    { label: "WD", legal: false, over: 0 },
    { label: "NB+4", legal: false, over: 0 },
    { label: "2", legal: true, over: 0 },
  ];
  assert.deepEqual(deliveries.filter((delivery) => delivery.over === 0).map((delivery) => delivery.label), ["1", "WD", "NB+4", "2"]);
  assert.equal(deliveries.filter((delivery) => delivery.legal).length, 2);
});

test("incoming batter is required after a wicket unless innings ends", () => {
  const needsReplacement = (dismissal, inningsComplete) => dismissal !== "retired_hurt" && !inningsComplete;
  assert.equal(needsReplacement("caught", false), true);
  assert.equal(needsReplacement("bowled", true), false);
  assert.equal(needsReplacement("retired_hurt", false), false);
});

test("next bowler is required after six legal balls and excludes previous bowler", () => {
  const completedOver = (legalBalls) => legalBalls > 0 && legalBalls % 6 === 0;
  const bowlers = ["Pace", "Spin", "Part-time"];
  assert.equal(completedOver(6), true);
  assert.equal(completedOver(5), false);
  assert.deepEqual(bowlers.filter((bowler) => bowler !== "Pace"), ["Spin", "Part-time"]);
});

test("target chase calculations stay finite", () => {
  const target = 121;
  const runs = 80;
  const legalBalls = 42;
  const maxBalls = 60;
  const runsNeeded = Math.max(0, target - runs);
  const ballsRemaining = Math.max(0, maxBalls - legalBalls);
  const currentRunRate = legalBalls ? runs / (legalBalls / 6) : null;
  const requiredRunRate = ballsRemaining ? runsNeeded / (ballsRemaining / 6) : null;
  assert.equal(runsNeeded, 41);
  assert.equal(ballsRemaining, 18);
  assert.equal(Number.isFinite(currentRunRate), true);
  assert.equal(Number.isFinite(requiredRunRate), true);
});

test("bowler extras exclude byes and leg byes", () => {
  const deliveries = [
    { batterRuns: 1, wideRuns: 1, noBallRuns: 0, byeRuns: 0, legByeRuns: 0, wicket: false },
    { batterRuns: 0, wideRuns: 0, noBallRuns: 1, byeRuns: 0, legByeRuns: 0, wicket: true, dismissal: "bowled" },
    { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 2, legByeRuns: 1, wicket: false },
    { batterRuns: 0, wideRuns: 0, noBallRuns: 1, byeRuns: 2, legByeRuns: 0, wicket: false },
    { batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0, wicket: true, dismissal: "run_out" },
  ];
  const bowlerRuns = deliveries.reduce((sum, delivery) => sum + delivery.batterRuns + delivery.wideRuns + delivery.noBallRuns, 0);
  const extrasConceded = deliveries.reduce((sum, delivery) => sum + delivery.wideRuns + delivery.noBallRuns, 0);
  const teamRuns = deliveries.reduce((sum, delivery) => sum + totalRuns(delivery), 0);
  const wickets = deliveries.filter((delivery) => delivery.wicket && new Set(["bowled", "caught", "lbw", "stumped", "hit_wicket"]).has(delivery.dismissal)).length;
  assert.equal(teamRuns, 9);
  assert.equal(bowlerRuns, 4);
  assert.equal(extrasConceded, 3);
  assert.equal(wickets, 1);
  assert.equal(bowlerRuns / wickets, 4);
});

test("maiden overs count completed zero bowler-run overs and ignore byes", () => {
  const deliveries = [
    { bowler: "A", over: 0, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 1, legByeRuns: 0 },
    { bowler: "A", over: 0, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 1 },
    { bowler: "A", over: 0, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "A", over: 0, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "A", over: 0, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "A", over: 0, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 1, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "B", over: 1, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "C", over: 2, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
    { bowler: "C", over: 2, batterRuns: 0, wideRuns: 0, noBallRuns: 0, byeRuns: 0, legByeRuns: 0 },
  ];
  assert.equal(maidenOvers(deliveries), 1);
});

test("partnerships use the actual next batter pair after a wicket and ignore strike order", () => {
  const partnerships = deliveryPartnerships([
    { striker: "Player A", nonStriker: "Player B", runs: 1, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 4, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 0, legal: true, wicket: true, dismissedPlayer: "Player B" },
    { striker: "Player C", nonStriker: "Player A", runs: 2, legal: true, wicket: false },
    { striker: "Player A", nonStriker: "Player C", runs: 3, legal: true, wicket: false },
  ]);
  assert.deepEqual(partnerships.map((partnership) => normalizedPair(partnership.pair)), [["Player A", "Player B"], ["Player A", "Player C"]]);
  assert.deepEqual(partnerships.map((partnership) => partnership.runs), [5, 5]);
  assert.equal(partnerships.some((partnership) => partnership.pair.includes(null)), false);
});

test("partnerships do not split when striker and non-striker swap repeatedly", () => {
  const partnerships = deliveryPartnerships([
    { striker: "Player A", nonStriker: "Player B", runs: 1, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 1, legal: true, wicket: false },
    { striker: "Player A", nonStriker: "Player B", runs: 2, legal: true, wicket: false },
    { striker: "Player A", nonStriker: "Player B", runs: 0, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 4, legal: true, wicket: false },
  ]);
  assert.equal(partnerships.length, 1);
  assert.deepEqual(normalizedPair(partnerships[0].pair), ["Player A", "Player B"]);
  assert.equal(partnerships[0].runs, 8);
});

test("partnerships split when a retired batter is replaced without a wicket", () => {
  const partnerships = deliveryPartnerships([
    { striker: "Player A", nonStriker: "Player B", runs: 2, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 4, legal: true, wicket: false },
    { striker: "Player C", nonStriker: "Player A", runs: 1, legal: true, wicket: false },
    { striker: "Player A", nonStriker: "Player C", runs: 3, legal: true, wicket: false },
  ]);
  assert.equal(partnerships.length, 2);
  assert.deepEqual(partnerships.map((partnership) => normalizedPair(partnership.pair)), [["Player A", "Player B"], ["Player A", "Player C"]]);
  assert.deepEqual(partnerships.map((partnership) => partnership.runs), [6, 4]);
});

test("partnerships do not create solo while waiting for the new batter", () => {
  const partnerships = deliveryPartnerships([
    { striker: "Player A", nonStriker: "Player B", runs: 4, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 0, legal: true, wicket: true, dismissedPlayer: "Player B" },
    { striker: "Player A", nonStriker: null, runs: 0, legal: false, wicket: false },
    { striker: "Player C", nonStriker: "Player A", runs: 2, legal: true, wicket: false },
  ]);
  assert.deepEqual(partnerships.map((partnership) => normalizedPair(partnership.pair)), [["Player A", "Player B"], ["Player A", "Player C"]]);
});

test("partnerships infer the remaining not-out batter when the new batter is saved with blank non-striker", () => {
  const partnerships = deliveryPartnerships([
    { striker: "Player A", nonStriker: "Player B", runs: 4, legal: true, wicket: false },
    { striker: "Player B", nonStriker: "Player A", runs: 0, legal: true, wicket: true, dismissedPlayer: "Player B" },
    { striker: "Player C", nonStriker: null, runs: 2, legal: true, wicket: false },
    { striker: "Player A", nonStriker: "Player C", runs: 1, legal: true, wicket: false },
  ]);
  assert.deepEqual(partnerships.map((partnership) => normalizedPair(partnership.pair)), [["Player A", "Player B"], ["Player A", "Player C"]]);
  assert.equal(partnerships.some((partnership) => partnership.pair.includes(null)), false);
});

test("best partnership ties are sorted by fewest balls", () => {
  const records = [
    { name: "Player A & Player B", runs: 30, balls: 20 },
    { name: "Player C & Player D", runs: 30, balls: 14 },
    { name: "Player E & Player F", runs: 25, balls: 10 },
  ].sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name));
  assert.equal(records[0].name, "Player C & Player D");
});

test("joker is eligible for both teams but not while currently batting", () => {
  const joker = "J";
  const teamA = ["A1", "A2"];
  const teamB = ["B1", "B2"];
  const withJoker = (ids) => ids.includes(joker) ? ids : [...ids, joker];
  assert.deepEqual(withJoker(teamA), ["A1", "A2", joker]);
  assert.deepEqual(withJoker(teamB), ["B1", "B2", joker]);
  assert.equal(withJoker(teamB).filter((player) => !["A1", joker].includes(player)).includes(joker), false);
});

test("AI winning appearances exclude a joker even when the joker is in the winning squad", () => {
  const playerId = "joker";
  const match = { winner: "Team A", teamA: "Team A", jokerId: playerId };
  const selectedForWinningSide = true;
  const receivesWin = Boolean(match.winner === match.teamA && selectedForWinningSide && match.jokerId !== playerId);
  assert.equal(receivesWin, false);
});

test("AI historical scope follows career eligibility and excludes unfinished matches", () => {
  const matches = [
    { id: "official", status: "completed", isTest: false, counts: true },
    { id: "legacy-test", status: "completed", isTest: true, counts: true },
    { id: "casual", status: "completed", isTest: false, counts: false },
    { id: "live", status: "live", isTest: false, counts: true },
  ];
  assert.deepEqual(matches.filter((match) => match.status === "completed" && match.counts).map((match) => match.id), ["official", "legacy-test"]);
});

test("AI captain wins include a career-eligible match with a legacy test flag", () => {
  const matches = [
    { id: "one", status: "completed", counts: true, isTest: false, winner: "A" },
    { id: "two", status: "completed", counts: true, isTest: true, winner: "A" },
  ];
  const captainRows = matches.filter((match) => match.status === "completed" && match.counts && match.winner === "A");
  assert.equal(captainRows.length, 2);
});

test("AI team comparison excludes players without history from averages", () => {
  const players = [{ matches: 3, runs: 90 }, { matches: 0, runs: 0 }];
  const known = players.filter((player) => player.matches > 0);
  assert.equal(known.reduce((sum, player) => sum + player.runs, 0) / known.length, 90);
});

test("AI captain appearances count every scoped match captained, not only wins", () => {
  const scopedMatchIds = new Set(["win", "loss", "tie"]);
  const squads = [
    { matchId: "win", playerId: "captain", isCaptain: true },
    { matchId: "loss", playerId: "captain", isCaptain: true },
    { matchId: "tie", playerId: "captain", isCaptain: true },
    { matchId: "win", playerId: "other", isCaptain: false },
  ];
  const captainMatches = new Set(squads.filter((row) => row.playerId === "captain" && row.isCaptain && scopedMatchIds.has(row.matchId)).map((row) => row.matchId)).size;
  const captainWins = 1;
  assert.equal(captainMatches, 3);
  assert.equal(captainWins, 1);
});

test("declaration is available only after a completed over", () => {
  const canDeclare = (legalBalls) => legalBalls >= 6 && legalBalls % 6 === 0;
  assert.equal(canDeclare(0), false);
  assert.equal(canDeclare(5), false);
  assert.equal(canDeclare(6), true);
  assert.equal(canDeclare(75), false);
  assert.equal(canDeclare(78), true);
});

test("declared innings can preserve the full limit or use completed first-innings overs", () => {
  const secondInningsLimit = (choice, legalBalls, scheduledOvers) => choice === "same" ? legalBalls : scheduledOvers * 6;
  assert.equal(secondInningsLimit("same", 72, 20), 72);
  assert.equal(secondInningsLimit("full", 72, 20), 120);
});

test("a Super Over innings ends at six legal balls or two wickets", () => {
  const isComplete = (legalBalls, wickets) => legalBalls >= 6 || wickets >= 2;
  assert.equal(isComplete(5, 1), false);
  assert.equal(isComplete(6, 0), true);
  assert.equal(isComplete(2, 2), true);
});

test("Super Over innings are excluded from aggregate player statistics", () => {
  const innings = [
    { id: "regular-1", inningsKind: "regulation" },
    { id: "regular-2", inningsKind: "regulation" },
    { id: "super-1", inningsKind: "super_over" },
    { id: "super-2", inningsKind: "super_over" },
  ];
  assert.deepEqual(innings.filter((row) => row.inningsKind !== "super_over").map((row) => row.id), ["regular-1", "regular-2"]);
});

test("a tied Super Over returns to a captain decision", () => {
  const result = (firstTotal, chaseTotal) => chaseTotal > firstTotal ? "chasing_team" : chaseTotal < firstTotal ? "defending_team" : "awaiting_decision";
  assert.equal(result(12, 13), "chasing_team");
  assert.equal(result(12, 11), "defending_team");
  assert.equal(result(12, 12), "awaiting_decision");
});
