import { Suspense } from "react";
import { PlayerComparisonClient } from "@/components/players/player-comparison-client";

export default function PlayerComparisonPage() {
  return (
    <Suspense fallback={<p className="text-sm text-[var(--muted)]">Loading player comparison...</p>}>
      <PlayerComparisonClient />
    </Suspense>
  );
}
